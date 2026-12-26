import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { ObjectLockingStorage } from '@/services/shared/object-lock/run-object-lock';
import {
  load_retention_coverage,
  retention_coverage_key,
  save_retention_coverage,
} from '@/services/shared/retention-extension/retention-coverage-record';
import { logger } from '@/utils/logger';

const OWNER = { workload: 'onedrive', owner_id: 'owner-1' } as const;
const COVERAGE = { snapshot_id: 'snap-1', covered_until: '2030-01-01T00:00:00.000Z' };

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

describe('retention coverage record', () => {
  it('sits in the state prefix of its workload', () => {
    expect(retention_coverage_key(OWNER)).toBe('onedrive/_meta/owner-1/retention.json');
    expect(retention_coverage_key({ ...OWNER, workload: 'outlook' })).toBe(
      '_meta/outlook-manifests/owners/owner-1/retention.json',
    );
  });

  it('reads back what was saved, and nothing when there is none', async () => {
    const { ctx } = in_memory_tenant_context();
    expect(await load_retention_coverage(ctx, OWNER)).toBeUndefined();

    await save_retention_coverage(ctx, OWNER, COVERAGE);

    expect(await load_retention_coverage(ctx, OWNER)).toEqual(COVERAGE);
  });

  it('is written without a lock in a run that locks everything else', async () => {
    const { ctx, retention_of } = in_memory_tenant_context();
    const policy = { mode: 'GOVERNANCE' as const, retain_until: COVERAGE.covered_until };
    const storage = new ObjectLockingStorage(ctx.storage, policy);

    await save_retention_coverage({ ...ctx, storage }, OWNER, COVERAGE);

    expect(retention_of(retention_coverage_key(OWNER))).toBeUndefined();
  });

  it('counts a damaged record as none', async () => {
    const { ctx, set_raw } = in_memory_tenant_context();
    set_raw(retention_coverage_key(OWNER), Buffer.from('damaged'));

    expect(await load_retention_coverage(ctx, OWNER)).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it.each([
    { owner_id: 'owner-2', ...COVERAGE },
    { owner_id: 'owner-1', snapshot_id: 'snap-1' },
    { owner_id: 'owner-1', ...COVERAGE, covered_until: 'soon' },
  ])('counts a record that says something else as none: %j', async (body) => {
    const { ctx } = in_memory_tenant_context();
    const key = retention_coverage_key(OWNER);
    await ctx.storage.put(key, ctx.encrypt(Buffer.from(JSON.stringify(body)), key));

    expect(await load_retention_coverage(ctx, OWNER)).toBeUndefined();
  });

  it('rejects when storage fails, so an outage is not taken for a missing record', async () => {
    const { ctx } = in_memory_tenant_context();
    vi.spyOn(ctx.storage, 'get').mockRejectedValue(new Error('connection reset'));

    await expect(load_retention_coverage(ctx, OWNER)).rejects.toThrow(StorageError);
  });
});
