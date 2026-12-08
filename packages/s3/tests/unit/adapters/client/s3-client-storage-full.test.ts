import { afterEach, describe, expect, it } from 'vitest';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { StorageFullError } from '@wisecom/atlas-types';
import { create_s3_client } from '@/adapters/client/s3-client.factory';
import { start_fake_s3, type FakeS3 } from '../fake-s3-server';

let backend: FakeS3 | undefined;
let client: S3Client | undefined;

afterEach(async () => {
  client?.destroy();
  await backend?.close();
});

async function write_against(status: number, code: string, message = code): Promise<void> {
  backend = await start_fake_s3(() => ({
    status,
    body: `<Error><Code>${code}</Code><Message>${message}</Message></Error>`,
    headers: { 'content-type': 'application/xml' },
  }));
  client = create_s3_client({
    s3_endpoint: backend.endpoint,
    s3_region: 'us-east-1',
    s3_access_key: '<redacted>',
    s3_secret_key: '<redacted>',
  });
  await client.send(new PutObjectCommand({ Bucket: 'atlas-test', Key: 'object', Body: 'test' }));
}

describe('S3 client capacity errors', () => {
  it.each([
    [507, 'UnexpectedCode'],
    [500, 'XMinioStorageFull'],
    [503, 'InsufficientStorage'],
    [403, 'QuotaExceeded'],
    [500, 'QuotaExceeded'],
    [503, 'EntityTooLarge', 'The bucket quota has been exceeded.'],
  ])('translates HTTP %i %s without a retry', async (status, code, message?: string) => {
    const write = write_against(status, code, message);

    await expect(write).rejects.toBeInstanceOf(StorageFullError);
    await expect(write).rejects.toMatchObject({
      code: 'ATLAS_STORAGE_FULL',
      cause: { name: code, $metadata: { httpStatusCode: status, attempts: 1 } },
    });
    expect(backend?.requests()).toBe(1);
  });

  it('leaves an ordinary EntityTooLarge as an object size limit', async () => {
    await expect(
      write_against(413, 'EntityTooLarge', 'The upload exceeds the maximum size.'),
    ).rejects.toMatchObject({ name: 'EntityTooLarge' });
    expect(backend?.requests()).toBe(1);
  });

  it('still retries a generic 503 on its normal budget', async () => {
    await expect(write_against(503, 'ServiceUnavailable')).rejects.toMatchObject({
      name: 'ServiceUnavailable',
    });
    expect(backend?.requests()).toBe(3);
  });
});
