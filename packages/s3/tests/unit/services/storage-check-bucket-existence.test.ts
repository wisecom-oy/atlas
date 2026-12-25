import 'reflect-metadata';
import {
  CreateBucketCommand,
  GetBucketVersioningCommand,
  GetObjectLockConfigurationCommand,
  HeadBucketCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { ConfiguredBucketNameResolver } from '@/adapters/bucket-management/configured-bucket-name-resolver';
import { ensure_bucket_exists } from '@/adapters/bucket-management/s3-bucket-manager';
import { S3ObjectStorage } from '@/adapters/s3-object-storage.adapter';
import { StorageCheckService } from '@/services/storage-check.service';

vi.mock('@/adapters/conditional-writes/s3-conditional-write-probe', () => ({
  probe_conditional_writes: vi.fn(async () => ({ support: 'supported' })),
}));

type BucketState = 'missing' | 'plain' | 'locked';

const BUCKET = 'atlas-tenant-1';
const LOCK_POLICY = { mode: 'COMPLIANCE', retain_until: '2099-01-01T00:00:00.000Z' } as const;

/** One bucket whose state a test changes between calls, as an operator would out of band. */
class FakeBucketS3 {
  head_status: 404 | 501 | 503 | undefined;

  constructor(public state: BucketState) {}

  readonly send = vi.fn(async (command: unknown): Promise<unknown> => {
    if (command instanceof CreateBucketCommand) {
      this.state = command.input.ObjectLockEnabledForBucket ? 'locked' : 'plain';
      return {};
    }
    if (command instanceof HeadBucketCommand) {
      if (this.head_status) throw s3_error('Unknown', this.head_status);
      if (this.state === 'missing') throw s3_error('NotFound', 404);
      return {};
    }
    if (this.state === 'missing') throw s3_error('NoSuchBucket', 404);
    if (command instanceof GetBucketVersioningCommand) {
      return this.state === 'locked' ? { Status: 'Enabled' } : {};
    }
    if (command instanceof GetObjectLockConfigurationCommand) {
      if (this.state === 'plain') throw s3_error('ObjectLockConfigurationNotFoundError', 404);
      return { ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } };
    }
    return {};
  });
}

function s3_error(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

describe('storage-check and whether the bucket exists (issue #1151)', () => {
  let buckets: BucketCache;

  function open(state: BucketState): {
    s3: FakeBucketS3;
    client: S3Client;
    service: StorageCheckService;
    storage: S3ObjectStorage;
  } {
    const s3 = new FakeBucketS3(state);
    const client = s3 as unknown as S3Client;
    return {
      s3,
      client,
      service: new StorageCheckService(
        client,
        buckets,
        new ConfiguredBucketNameResolver(undefined),
      ),
      storage: new S3ObjectStorage(client, BUCKET, buckets),
    };
  }

  beforeEach(() => {
    buckets = new BucketCache();
  });

  it('names a missing bucket and keeps the other fields as they were', async () => {
    const result = await open('missing').service.check_storage('tenant-1', { mode: 'COMPLIANCE' });

    expect(result).toMatchObject({
      bucket: BUCKET,
      bucket_exists: false,
      reachable: true,
      versioning_enabled: false,
      object_lock_enabled: false,
      mode_supported: false,
    });
  });

  it('reports an existing bucket without versioning as present', async () => {
    const result = await open('plain').service.check_storage('tenant-1', { mode: 'COMPLIANCE' });

    expect(result).toMatchObject({
      bucket_exists: true,
      reachable: true,
      versioning_enabled: false,
      object_lock_enabled: false,
      mode_supported: true,
    });
  });

  it('leaves existence out when the endpoint does not implement HeadBucket', async () => {
    const { s3, service } = open('locked');
    s3.head_status = 501;

    const result = await service.check_storage('tenant-1');

    expect(result).not.toHaveProperty('bucket_exists');
    expect(result.unsupported_probes).toEqual(['head_bucket']);
  });

  it('reports a bucket created after the first check as ready on the same instance', async () => {
    const { s3, service } = open('missing');
    await service.check_storage('tenant-1', { mode: 'COMPLIANCE' });

    s3.state = 'locked';
    const result = await service.check_storage('tenant-1', { mode: 'COMPLIANCE' });

    expect(result).toMatchObject({
      bucket_exists: true,
      versioning_enabled: true,
      object_lock_enabled: true,
      mode_supported: true,
    });
  });

  it('does not keep a positive answer once the bucket is gone', async () => {
    const { s3, service } = open('locked');
    await service.check_storage('tenant-1');

    s3.state = 'missing';
    const result = await service.check_storage('tenant-1');

    expect(result).toMatchObject({ bucket_exists: false, object_lock_enabled: false });
  });

  it('lets a locked backup create the bucket a check found missing', async () => {
    const { client, service, storage } = open('missing');
    await service.check_storage('tenant-1', { mode: 'COMPLIANCE' });

    await ensure_bucket_exists(client, BUCKET, buckets);

    await expect(storage.validate_object_lock_policy(LOCK_POLICY)).resolves.toBeUndefined();
  });

  it('refreshes what the backup path remembers, for every mode', async () => {
    const { s3, service, storage } = open('plain');
    await expect(storage.validate_object_lock_policy(LOCK_POLICY)).rejects.toThrow(/versioning/);

    s3.state = 'locked';
    await service.check_storage('tenant-1');

    await expect(storage.validate_object_lock_policy(LOCK_POLICY)).resolves.toBeUndefined();
  });

  it('keeps the backup memo when the check itself fails', async () => {
    const { s3, service, storage } = open('locked');
    await storage.validate_object_lock_policy(LOCK_POLICY);

    s3.head_status = 503;
    await expect(service.check_storage('tenant-1')).rejects.toThrow();
    s3.send.mockClear();

    await storage.validate_object_lock_policy(LOCK_POLICY);
    expect(s3.send).not.toHaveBeenCalled();
  });
});
