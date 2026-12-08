import { ConfigError } from '@wisecom/atlas-types';
import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ensure_bucket_exists,
  probe_bucket_immutability,
} from '@/adapters/bucket-management/s3-bucket-manager';

/**
 * Commands a test does not script answer `{}`, so the lifecycle read-back after a create sees a
 * configuration it can verify. An unanswered read-back now falls back to the base rules (#918).
 */
function make_mock_s3(): { send: ReturnType<typeof vi.fn> } {
  return { send: vi.fn().mockResolvedValue({}) };
}

describe('s3-bucket-manager', () => {
  let mock_s3: ReturnType<typeof make_mock_s3>;
  let buckets: BucketCache;

  beforeEach(() => {
    mock_s3 = make_mock_s3();
    buckets = new BucketCache();
  });

  it('creates lock-capable buckets with housekeeping lifecycle rules (issue #30)', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    await ensure_bucket_exists(mock_s3 as never, 'new-bucket', buckets);

    // HeadBucket, CreateBucket, the lifecycle put and its read-back (issue #918).
    expect(mock_s3.send).toHaveBeenCalledTimes(4);
    const create_cmd = mock_s3.send.mock.calls[1][0];
    expect(create_cmd.input.Bucket).toBe('new-bucket');
    expect(create_cmd.input.ObjectLockEnabledForBucket).toBe(true);
    const lifecycle_cmd = mock_s3.send.mock.calls[2][0];
    expect(lifecycle_cmd.input.Bucket).toBe('new-bucket');
    const rules = lifecycle_cmd.input.LifecycleConfiguration.Rules;
    expect(rules).toHaveLength(11);
    // Combined rule: MinIO rejects AbortIncompleteMultipartUpload as a sole action
    expect(rules[0].AbortIncompleteMultipartUpload).toEqual({ DaysAfterInitiation: 7 });
    expect(rules[0].Expiration?.ExpiredObjectDeleteMarker).toBe(true);
    expect(rules[1].NoncurrentVersionExpiration).toEqual({ NoncurrentDays: 30 });
  });

  it('falls back to a plain bucket when the backend rejects Object Lock at creation', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotImplemented' }))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});

    await ensure_bucket_exists(mock_s3 as never, 'plain-bucket', buckets);

    expect(mock_s3.send).toHaveBeenCalledTimes(5);
    const retry_cmd = mock_s3.send.mock.calls[2][0];
    expect(retry_cmd.input.Bucket).toBe('plain-bucket');
    expect(retry_cmd.input.ObjectLockEnabledForBucket).toBeUndefined();
  });

  it('rethrows creation errors that are not a lock-capability rejection', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'AccessDenied' }));

    await expect(ensure_bucket_exists(mock_s3 as never, 'forbidden', buckets)).rejects.toThrow(
      'denied',
    );
    expect(mock_s3.send).toHaveBeenCalledTimes(2);
  });

  it('uses a bucket a concurrent run created between the probe and the create (#551)', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'BucketAlreadyOwnedByYou' }))
      .mockResolvedValueOnce({});

    await expect(ensure_bucket_exists(mock_s3 as never, 'raced', buckets)).resolves.toBeUndefined();

    // Lifecycle rules are still applied: the 409 may be an SDK retry of this run's own create,
    // in which case nobody else will. The put is idempotent and best-effort.
    expect(mock_s3.send).toHaveBeenCalledTimes(4);
    expect(mock_s3.send.mock.calls[2][0].input.LifecycleConfiguration).toBeDefined();
    expect(buckets.is_bucket_checked('raced')).toBe(true);
  });

  it('uses a raced bucket on the plain-bucket fallback path too', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotImplemented' }))
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'BucketAlreadyOwnedByYou' }))
      .mockResolvedValueOnce({});

    await expect(ensure_bucket_exists(mock_s3 as never, 'raced', buckets)).resolves.toBeUndefined();
    expect(mock_s3.send).toHaveBeenCalledTimes(5);
    expect(buckets.is_bucket_checked('raced')).toBe(true);
  });

  it('refuses a bucket name another account already owns', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockRejectedValueOnce(Object.assign(new Error('taken'), { name: 'BucketAlreadyExists' }));

    await expect(ensure_bucket_exists(mock_s3 as never, 'taken', buckets)).rejects.toThrow('taken');
    expect(buckets.is_bucket_checked('taken')).toBe(false);
  });

  it('swallows lifecycle errors on unsupported backends', async () => {
    mock_s3.send
      .mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }))
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('NotImplemented'))
      .mockRejectedValueOnce(new Error('NotImplemented'));

    await expect(
      ensure_bucket_exists(mock_s3 as never, 'no-lifecycle', buckets),
    ).resolves.toBeUndefined();
    // The full rule set, then the two base rules (issue #918).
    expect(mock_s3.send).toHaveBeenCalledTimes(4);
  });

  it('skips creation when bucket already exists', async () => {
    mock_s3.send.mockResolvedValueOnce({});

    await ensure_bucket_exists(mock_s3 as never, 'existing', buckets);
    expect(mock_s3.send).toHaveBeenCalledTimes(1);
  });

  it('caches after first check and skips on second call', async () => {
    mock_s3.send.mockResolvedValueOnce({});

    await ensure_bucket_exists(mock_s3 as never, 'cached', buckets);
    await ensure_bucket_exists(mock_s3 as never, 'cached', buckets);

    expect(mock_s3.send).toHaveBeenCalledTimes(1);
  });

  it('rethrows unexpected errors from HeadBucket', async () => {
    mock_s3.send.mockRejectedValueOnce(new Error('AccessDenied'));

    await expect(ensure_bucket_exists(mock_s3 as never, 'atlas-tenant', buckets)).rejects.toThrow(
      'AccessDenied',
    );
  });

  describe('bucket names S3 rejects (issue #598)', () => {
    const long_domain = `${'a'.repeat(50)}.onmicrosoft.com`;

    it.each([
      ['an uppercase tenant ID', 'atlas-Contoso.onmicrosoft.com'],
      ['a tenant domain over 57 characters', `atlas-${long_domain}`],
    ])('refuses to create a bucket for %s with ConfigError', async (_case, bucket) => {
      mock_s3.send.mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }));

      await expect(ensure_bucket_exists(mock_s3 as never, bucket, buckets)).rejects.toBeInstanceOf(
        ConfigError,
      );
      expect(mock_s3.send).toHaveBeenCalledTimes(1);
    });

    it('names the bucket rule when S3 refuses to even look the name up', async () => {
      const rejected = Object.assign(new Error('Bad Request'), { name: 'InvalidBucketName' });
      mock_s3.send.mockRejectedValueOnce(rejected);

      const error = await ensure_bucket_exists(
        mock_s3 as never,
        'atlas-Contoso.onmicrosoft.com',
        buckets,
      ).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toMatch(/lowercase/);
      expect((error as Error).cause).toBe(rejected);
    });

    it('names the bucket rule when S3 refuses the immutability probe for that name', async () => {
      const rejected = Object.assign(new Error('Bad Request'), { name: 'InvalidBucketName' });
      mock_s3.send.mockRejectedValueOnce(rejected);

      const error = await probe_bucket_immutability(
        mock_s3 as never,
        'atlas-Contoso.onmicrosoft.com',
        buckets,
      ).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).cause).toBe(rejected);
    });

    it('keeps using an existing bucket a lenient backend accepted under such a name', async () => {
      mock_s3.send.mockResolvedValueOnce({});

      await ensure_bucket_exists(mock_s3 as never, 'atlas-Contoso.onmicrosoft.com', buckets);

      expect(mock_s3.send).toHaveBeenCalledTimes(1);
    });
  });

  it('probes versioning and object lock state', async () => {
    mock_s3.send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Status: 'Enabled' })
      .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } });

    const result = await probe_bucket_immutability(mock_s3 as never, 'bucket-a', buckets, {
      mode: 'GOVERNANCE',
    });

    expect(result.bucket).toBe('bucket-a');
    expect(result.versioning_enabled).toBe(true);
    expect(result.object_lock_enabled).toBe(true);
    expect(result.mode_supported).toBe(true);
  });

  it('memoizes immutability probe by bucket and mode', async () => {
    mock_s3.send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Status: 'Enabled' })
      .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } });

    await probe_bucket_immutability(mock_s3 as never, 'bucket-b', buckets, { mode: 'GOVERNANCE' });
    await probe_bucket_immutability(mock_s3 as never, 'bucket-b', buckets, { mode: 'GOVERNANCE' });

    expect(mock_s3.send).toHaveBeenCalledTimes(3);
  });

  it('returns not-ready probe result when bucket is missing', async () => {
    mock_s3.send.mockRejectedValueOnce(
      Object.assign(new Error('The specified bucket does not exist'), {
        name: 'Unknown',
        $metadata: { httpStatusCode: 404 },
      }),
    );

    const result = await probe_bucket_immutability(mock_s3 as never, 'missing-bucket', buckets, {
      mode: 'GOVERNANCE',
    });

    expect(result.reachable).toBe(true);
    expect(result.versioning_enabled).toBe(false);
    expect(result.object_lock_enabled).toBe(false);
    expect(result.mode_supported).toBe(false);
  });
});
