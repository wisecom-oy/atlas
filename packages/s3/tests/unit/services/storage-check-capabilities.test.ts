import 'reflect-metadata';
import type { S3Client } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { ConfiguredBucketNameResolver } from '@/adapters/bucket-management/configured-bucket-name-resolver';
import { probe_conditional_writes } from '@/adapters/conditional-writes/s3-conditional-write-probe';
import { StorageCheckService } from '@/services/storage-check.service';

vi.mock('@/adapters/conditional-writes/s3-conditional-write-probe', () => ({
  probe_conditional_writes: vi.fn(async () => ({ support: 'supported' })),
}));

describe('storage-check when a backend declines an operation', () => {
  const mock_s3 = { send: vi.fn() };
  let service: StorageCheckService;

  beforeEach(() => {
    mock_s3.send.mockReset().mockResolvedValue({});
    service = new StorageCheckService(
      mock_s3 as unknown as S3Client,
      new BucketCache(),
      new ConfiguredBucketNameResolver(undefined),
    );
  });

  it('does not infer an absent bucket from a generic lifecycle 404', async () => {
    mock_s3.send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(
        Object.assign(new Error(), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }),
      );

    const result = await service.check_storage('tenant-1');

    expect(result.reachable).toBe(true);
    expect(result.lifecycle).toEqual({
      status: 'not_checked',
      detail: 'the backend returned NotFound for lifecycle readback',
    });
  });

  it('continues the Garage check when Object Lock returns HTTP 501', async () => {
    const ignored = { support: 'ignored', detail: 'accepted the stale ETag' } as const;
    vi.mocked(probe_conditional_writes).mockResolvedValueOnce(ignored);
    mock_s3.send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(
        Object.assign(new Error('unimplemented action'), { $metadata: { httpStatusCode: 501 } }),
      );

    const result = await service.check_storage('tenant-1');

    expect(result).toMatchObject({
      object_lock_enabled: false,
      unsupported_probes: ['object_lock'],
      lifecycle: { status: 'checked' },
      conditional_writes: ignored,
    });
  });

  it.each([
    ['VERSITYGW', 'unsupported'],
    ['another-server', 'not_checked'],
  ])('reports a lifecycle 501 from %s as %s without writing rules', async (server, status) => {
    mock_s3.send
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Status: 'Enabled' })
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(
        Object.assign(new Error('not implemented'), {
          $metadata: { httpStatusCode: 501 },
          $response: { headers: { server } },
        }),
      );

    const result = await service.check_storage('tenant-1');

    expect(result.lifecycle.status).toBe(status);
    expect(mock_s3.send).toHaveBeenCalledTimes(4);
  });

  it('reports an explicitly refused lifecycle write even when readback succeeds', async () => {
    mock_s3.send
      .mockResolvedValueOnce({ Rules: [] })
      .mockRejectedValueOnce(
        Object.assign(new Error('unimplemented action'), { $metadata: { httpStatusCode: 501 } }),
      );

    const result = await service.check_storage('tenant-1', { apply_lifecycle: true });

    expect(result.lifecycle).toMatchObject({ status: 'unsupported' });
    expect(result.lifecycle_update).toMatchObject({ status: 'failed', write_unsupported: true });
    expect(result.conditional_writes).toEqual({ support: 'supported' });
  });
});
