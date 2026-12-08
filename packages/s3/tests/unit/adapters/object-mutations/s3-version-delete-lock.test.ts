import {
  GetObjectLegalHoldCommand,
  GetObjectRetentionCommand,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { ObjectLockRetainedError } from '@wisecom/atlas-types';
import { describe, expect, it, vi } from 'vitest';
import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { S3ObjectStorage } from '@/adapters/s3-object-storage.adapter';

const BUCKET = 'test-bucket';
const KEY = 'data/a';
const VERSION_ID = 'v1';

function storage_over(send: ReturnType<typeof vi.fn>): S3ObjectStorage {
  return new S3ObjectStorage({ send } as never, BUCKET, new BucketCache());
}

function access_denied(message = 'Access Denied', status = 403): S3ServiceException {
  return new S3ServiceException({
    name: 'AccessDenied',
    message,
    $fault: 'client',
    $metadata: { httpStatusCode: status },
  });
}

describe('S3ObjectStorage.delete_version lock verification', () => {
  it('counts a SeaweedFS 403 as retained when the same version has unexpired retention', async () => {
    const failure = access_denied('Access Denied.');
    const send = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        Retention: { Mode: 'GOVERNANCE', RetainUntilDate: new Date('2099-01-01T00:00:00Z') },
      });

    const deletion = storage_over(send).delete_version(KEY, VERSION_ID);

    await expect(deletion).rejects.toBeInstanceOf(ObjectLockRetainedError);
    await expect(deletion).rejects.toHaveProperty('cause', failure);
    expect(send).toHaveBeenCalledTimes(2);
    const command = send.mock.calls[1]?.[0];
    expect(command).toBeInstanceOf(GetObjectRetentionCommand);
    expect(command).toHaveProperty('input', { Bucket: BUCKET, Key: KEY, VersionId: VERSION_ID });
  });

  it('counts a CloudServer 403 as retained when a legal hold is on and retention is unreadable', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(access_denied())
      .mockRejectedValueOnce(access_denied())
      .mockResolvedValueOnce({ LegalHold: { Status: 'ON' } });

    await expect(storage_over(send).delete_version(KEY, VERSION_ID)).rejects.toBeInstanceOf(
      ObjectLockRetainedError,
    );
    const command = send.mock.calls[2]?.[0];
    expect(command).toBeInstanceOf(GetObjectLegalHoldCommand);
    expect(command).toHaveProperty('input', { Bucket: BUCKET, Key: KEY, VersionId: VERSION_ID });
  });

  it('preserves the original 403 when retention has expired and the legal hold is off', async () => {
    const failure = access_denied();
    const send = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        Retention: { Mode: 'GOVERNANCE', RetainUntilDate: new Date('2000-01-01T00:00:00Z') },
      })
      .mockResolvedValueOnce({ LegalHold: { Status: 'OFF' } });

    await expect(storage_over(send).delete_version(KEY, VERSION_ID)).rejects.toBe(failure);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('preserves the original 403 when neither lookup succeeds', async () => {
    const failure = access_denied();
    const send = vi.fn().mockRejectedValueOnce(failure).mockRejectedValue(access_denied());

    await expect(storage_over(send).delete_version(KEY, VERSION_ID)).rejects.toBe(failure);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('skips lock lookups after a successful delete', async () => {
    const send = vi.fn().mockResolvedValueOnce({});

    await storage_over(send).delete_version(KEY, VERSION_ID);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('skips lock lookups after a non-403 failure', async () => {
    const failure = access_denied('Bad request', 400);
    const send = vi.fn().mockRejectedValueOnce(failure);

    await expect(storage_over(send).delete_version(KEY, VERSION_ID)).rejects.toBe(failure);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('skips lock lookups when the refusal already names a lock', async () => {
    const send = vi.fn().mockRejectedValueOnce(access_denied('Forbidden by object lock'));

    await expect(storage_over(send).delete_version(KEY, VERSION_ID)).rejects.toBeInstanceOf(
      ObjectLockRetainedError,
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
});
