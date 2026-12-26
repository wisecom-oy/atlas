import { describe, expect, it, vi } from 'vitest';
import {
  GetObjectRetentionCommand,
  PutObjectRetentionCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  read_object_retention,
  set_object_retention,
} from '@/adapters/object-lock/s3-object-retention';
import { s3_error, start_fake_s3, type FakeReply } from '../fake-s3-server';

const RETAIN_UNTIL = new Date('2030-01-01T00:00:00.000Z');

async function read_answering(reply: FakeReply): Promise<unknown> {
  const s3 = await start_fake_s3(() => reply);
  try {
    return await read_object_retention(s3.client, 'bucket', 'key');
  } finally {
    await s3.close();
  }
}

describe('read_object_retention', () => {
  it('reads the mode and date over HTTP', async () => {
    const body =
      '<Retention><Mode>COMPLIANCE</Mode>' +
      '<RetainUntilDate>2030-01-01T00:00:00.000Z</RetainUntilDate></Retention>';

    await expect(read_answering({ status: 200, body })).resolves.toEqual({
      mode: 'COMPLIANCE',
      retain_until: RETAIN_UNTIL,
    });
  });

  it.each([
    ['AWS S3', 404],
    ['MinIO', 400],
  ])('reads an object without a lock as none, as %s answers it', async (_backend, status) => {
    await expect(
      read_answering(s3_error(status, 'NoSuchObjectLockConfiguration')),
    ).resolves.toBeUndefined();
  });

  it.each([
    [404, 'NoSuchKey'],
    [403, 'AccessDenied'],
    [400, 'InvalidRequest'],
  ])('rejects on HTTP %i %s, which is not an unlocked object', async (status, code) => {
    await expect(read_answering(s3_error(status, code))).rejects.toMatchObject({ name: code });
  });

  it('asks for the retention of the current version', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));

    await expect(
      read_object_retention({ send } as unknown as S3Client, 'bucket', 'key'),
    ).resolves.toBeUndefined();
    const command = send.mock.calls[0]?.[0] as GetObjectRetentionCommand;
    expect(command).toBeInstanceOf(GetObjectRetentionCommand);
    expect(command.input).toEqual({ Bucket: 'bucket', Key: 'key' });
  });
});

describe('set_object_retention', () => {
  it('sends the mode and date without asking for a governance bypass', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));

    await set_object_retention({ send } as unknown as S3Client, 'bucket', 'key', {
      mode: 'GOVERNANCE',
      retain_until: RETAIN_UNTIL,
    });

    const command = send.mock.calls[0]?.[0] as PutObjectRetentionCommand;
    expect(command).toBeInstanceOf(PutObjectRetentionCommand);
    expect(command.input).toEqual({
      Bucket: 'bucket',
      Key: 'key',
      Retention: { Mode: 'GOVERNANCE', RetainUntilDate: RETAIN_UNTIL },
    });
  });
});
