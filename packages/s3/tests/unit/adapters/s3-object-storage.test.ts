import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ObjectLockRetainedError } from '@wisecom/atlas-types';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { S3ObjectStorage } from '@/adapters/s3-object-storage.adapter';
import { remember_conditional_writes_enforced } from './conditional-writes/conditional-write-verdict';
import {
  ObjectLockUnsupportedError,
  ObjectLockVersioningDisabledError,
} from '@/adapters/object-lock/object-lock.errors';
import { PreconditionFailedError } from '@/adapters/conditional-writes/conditional-write.errors';

function make_mock_s3(): { send: ReturnType<typeof vi.fn> } {
  return { send: vi.fn() };
}

describe('S3ObjectStorage', () => {
  let buckets: BucketCache;
  let mock_s3: ReturnType<typeof make_mock_s3>;
  let storage: S3ObjectStorage;
  const bucket = 'test-bucket';

  beforeEach(async () => {
    mock_s3 = make_mock_s3();
    buckets = new BucketCache();
    await remember_conditional_writes_enforced(buckets, bucket);
    storage = new S3ObjectStorage(mock_s3 as never, bucket, buckets);
  });

  describe('put', () => {
    it('sends PutObjectCommand with Content-MD5', async () => {
      const data = Buffer.from('test data');
      mock_s3.send.mockResolvedValueOnce({});

      await storage.put('my-key', data, { custom: 'meta' });

      expect(mock_s3.send).toHaveBeenCalledOnce();
      const cmd = mock_s3.send.mock.calls[0][0];
      expect(cmd.input.Bucket).toBe(bucket);
      expect(cmd.input.Key).toBe('my-key');
      expect(cmd.input.Body).toBe(data);
      expect(cmd.input.ContentMD5).toBeDefined();
      expect(cmd.input.Metadata).toEqual({ custom: 'meta' });
    });

    it('computes correct base64 Content-MD5', async () => {
      const { createHash: create_hash } = await import('node:crypto');
      const data = Buffer.from('hello');
      const expected_md5 = create_hash('md5').update(data).digest('base64');
      mock_s3.send.mockResolvedValueOnce({});

      await storage.put('k', data);

      const cmd = mock_s3.send.mock.calls[0][0];
      expect(cmd.input.ContentMD5).toBe(expected_md5);
    });

    it('maps if_none_match to a create-only IfNoneMatch header', async () => {
      mock_s3.send.mockResolvedValueOnce({});

      await storage.put('k', Buffer.from('v'), undefined, undefined, undefined, true);

      const cmd = mock_s3.send.mock.calls[0][0];
      expect(cmd.input.IfNoneMatch).toBe('*');
      expect(cmd.input.IfMatch).toBeUndefined();
    });

    it('throws PreconditionFailedError on a 409 ConditionalRequestConflict (#551)', async () => {
      // S3 answers 409 rather than 412 when two conditional writes to one key arrive together.
      // Both mean the same to a compare-and-swap loop: re-read and try again.
      mock_s3.send.mockRejectedValueOnce(
        new S3ServiceException({
          name: 'ConditionalRequestConflict',
          $fault: 'client',
          $metadata: { httpStatusCode: 409 },
        }),
      );

      await expect(
        storage.put('k', Buffer.from('v'), undefined, undefined, '"etag"'),
      ).rejects.toBeInstanceOf(PreconditionFailedError);
    });

    it('rethrows an unrelated 409 unchanged', async () => {
      const err = new S3ServiceException({
        name: 'OperationAborted',
        $fault: 'client',
        $metadata: { httpStatusCode: 409 },
      });
      mock_s3.send.mockRejectedValueOnce(err);

      await expect(storage.put('k', Buffer.from('v'))).rejects.toBe(err);
    });

    it('throws PreconditionFailedError when a create-only write hits an existing key', async () => {
      const err = Object.assign(new Error('PreconditionFailed'), {
        name: 'PreconditionFailed',
        $metadata: { httpStatusCode: 412 },
      });
      mock_s3.send.mockRejectedValueOnce(err);

      await expect(
        storage.put('k', Buffer.from('v'), undefined, undefined, undefined, true),
      ).rejects.toBeInstanceOf(PreconditionFailedError);
    });

    it('applies object lock options for immutable upload', async () => {
      mock_s3.send
        .mockResolvedValueOnce({}) // HeadBucket
        .mockResolvedValueOnce({ Status: 'Enabled' }) // GetBucketVersioning
        .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } }) // GetObjectLockConfiguration
        .mockResolvedValueOnce({}); // PutObject

      await storage.put('immutable', Buffer.from('body'), undefined, {
        mode: 'GOVERNANCE',
        retain_until: '2026-04-08T12:00:00.000Z',
      });

      const cmd = mock_s3.send.mock.calls.at(-1)?.[0];
      expect(cmd.input.ObjectLockMode).toBe('GOVERNANCE');
      expect(cmd.input.ObjectLockRetainUntilDate).toBeInstanceOf(Date);
    });

    it('fails with versioning-specific error when immutability requested and versioning is disabled', async () => {
      mock_s3.send
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ Status: 'Suspended' })
        .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } });

      await expect(
        storage.put('immutable', Buffer.from('body'), undefined, {
          mode: 'GOVERNANCE',
          retain_until: '2026-04-08T12:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(ObjectLockVersioningDisabledError);
    });

    it('fails with object-lock-specific error when object lock is disabled', async () => {
      mock_s3.send
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ Status: 'Enabled' })
        .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Disabled' } });

      await expect(
        storage.put('immutable', Buffer.from('body'), undefined, {
          mode: 'GOVERNANCE',
          retain_until: '2026-04-08T12:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(ObjectLockUnsupportedError);
    });
  });

  describe('get', () => {
    it('returns buffer from response body', async () => {
      const body_bytes = new Uint8Array([1, 2, 3]);
      mock_s3.send.mockResolvedValueOnce({
        Body: { transformToByteArray: async () => body_bytes },
      });

      const result = await storage.get('key');
      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result).toEqual(Buffer.from(body_bytes));
    });

    it('throws on empty body', async () => {
      mock_s3.send.mockResolvedValueOnce({ Body: undefined });
      await expect(storage.get('key')).rejects.toThrow('Empty response body');
    });
  });

  describe('exists', () => {
    it('returns true when HeadObject succeeds', async () => {
      mock_s3.send.mockResolvedValueOnce({});
      expect(await storage.exists('key')).toBe(true);
    });

    it('returns false on NotFound', async () => {
      mock_s3.send.mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotFound' }));
      expect(await storage.exists('key')).toBe(false);
    });

    it('rethrows unexpected errors', async () => {
      mock_s3.send.mockRejectedValueOnce(new Error('network failure'));
      await expect(storage.exists('key')).rejects.toThrow('network failure');
    });
  });

  describe('delete', () => {
    it('sends DeleteObjectCommand', async () => {
      mock_s3.send.mockResolvedValueOnce({});
      await storage.delete('key');

      const cmd = mock_s3.send.mock.calls[0][0];
      expect(cmd.input.Bucket).toBe(bucket);
      expect(cmd.input.Key).toBe('key');
    });

    // Issue #40: callers used to grep the message themselves. The wording heuristic belongs to
    // the layer that speaks S3, and only retention may be reported as retained: filing an IAM
    // gap that way tells an operator an erasure is on track when it is not.
    it.each([
      ['InvalidRequest: Object is WORM protected and cannot be overwritten'],
      ['AccessDenied: Access Denied because object protected by object lock'],
      ['AccessDenied: Object Lock retention in effect'],
      ['InvalidRequest: a legal hold is in place'],
    ])('raises ObjectLockRetainedError for %s', async (message) => {
      mock_s3.send.mockRejectedValueOnce(new Error(message));

      await expect(storage.delete('key')).rejects.toBeInstanceOf(ObjectLockRetainedError);
    });

    it('leaves a bare permission denial as it is, never as retained', async () => {
      mock_s3.send.mockRejectedValueOnce(new Error('AccessDenied: Access Denied'));

      const failure = await storage.delete('key').catch((err: unknown) => err);
      expect(failure).not.toBeInstanceOf(ObjectLockRetainedError);
      expect((failure as Error).message).toContain('Access Denied');
    });

    it('carries the original error as the cause of a retention refusal', async () => {
      const raw = new Error('AccessDenied: Access Denied because object protected by object lock');
      mock_s3.send.mockRejectedValueOnce(raw);

      const failure = (await storage.delete('key').catch((err: unknown) => err)) as Error;
      expect(failure.cause).toBe(raw);
    });
  });

  describe('delete_version', () => {
    it('raises ObjectLockRetainedError when a version is under retention', async () => {
      mock_s3.send.mockRejectedValueOnce(
        new Error('AccessDenied: Object Lock retention in effect'),
      );

      await expect(storage.delete_version('key', 'v1')).rejects.toBeInstanceOf(
        ObjectLockRetainedError,
      );
    });
  });

  describe('list', () => {
    it('collects keys from single page', async () => {
      mock_s3.send.mockResolvedValueOnce({
        Contents: [{ Key: 'a' }, { Key: 'b' }],
        NextContinuationToken: undefined,
      });

      const keys = await storage.list('prefix/');
      expect(keys).toEqual(['a', 'b']);
    });

    it('paginates across multiple pages', async () => {
      mock_s3.send
        .mockResolvedValueOnce({
          Contents: [{ Key: 'a' }],
          NextContinuationToken: 'tok',
        })
        .mockResolvedValueOnce({
          Contents: [{ Key: 'b' }],
          NextContinuationToken: undefined,
        });

      const keys = await storage.list('prefix/');
      expect(keys).toEqual(['a', 'b']);
      expect(mock_s3.send).toHaveBeenCalledTimes(2);
    });

    it('returns empty array when no contents', async () => {
      mock_s3.send.mockResolvedValueOnce({ Contents: undefined });
      expect(await storage.list('x')).toEqual([]);
    });
  });

  describe('probe_immutability', () => {
    it('uses cached probe result per bucket', async () => {
      mock_s3.send
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ Status: 'Enabled' })
        .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } });

      const first = await storage.probe_immutability({ mode: 'GOVERNANCE' });
      const second = await storage.probe_immutability({ mode: 'GOVERNANCE' });

      expect(first.object_lock_enabled).toBe(true);
      expect(second.object_lock_enabled).toBe(true);
      expect(mock_s3.send).toHaveBeenCalledTimes(3);
    });
  });

  describe('validate_object_lock_policy', () => {
    const policy = { mode: 'COMPLIANCE' as const, retain_until: '2026-04-08T12:00:00.000Z' };

    it('passes on a lock-capable bucket without writing anything', async () => {
      mock_s3.send
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ Status: 'Enabled' })
        .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } });

      await expect(storage.validate_object_lock_policy(policy)).resolves.toBeUndefined();
      const sent = mock_s3.send.mock.calls.map((c) => c[0].constructor.name);
      expect(sent).not.toContain('PutObjectCommand');
      expect(sent).not.toContain('PutObjectLockConfigurationCommand');
    });

    it('rejects a bucket without Object Lock', async () => {
      mock_s3.send
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ Status: 'Enabled' })
        .mockResolvedValueOnce({ ObjectLockConfiguration: { ObjectLockEnabled: 'Disabled' } });

      await expect(storage.validate_object_lock_policy(policy)).rejects.toBeInstanceOf(
        ObjectLockUnsupportedError,
      );
    });

    it('accepts a policy with no retain-until without probing', async () => {
      await expect(
        storage.validate_object_lock_policy({ mode: 'GOVERNANCE' }),
      ).resolves.toBeUndefined();
      expect(mock_s3.send).not.toHaveBeenCalled();
    });
  });
});
