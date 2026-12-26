import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  in_memory_tenant_context,
  type InMemoryTenantContext,
} from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { retention_coverage_key } from '@/services/shared/retention-extension/retention-coverage-record';
import {
  extend_snapshot_retention,
  with_retention_extension,
  type ReferencedSnapshot,
  type RetentionExtensionRun,
} from '@/services/shared/retention-extension/extend-snapshot-retention';
import { logger } from '@/utils/logger';

const OWNER = { workload: 'contacts', owner_id: 'owner-1' } as const;
const UNTIL = new Date(Date.now() + 90 * 86_400_000).toISOString();

const SNAPSHOT: ReferencedSnapshot = {
  snapshot_id: 'snap-2',
  previous_snapshot_id: 'snap-1',
  documents: async () => ['manifest'],
  content: async () => ['a', 'b', undefined, 'a'],
  added_content: async () => ['b'],
};

async function bucket_with(...keys: string[]): Promise<InMemoryTenantContext> {
  const bucket = in_memory_tenant_context();
  for (const key of keys) await bucket.ctx.storage.put(key, Buffer.from(key));
  return bucket;
}

function run_on(
  { ctx }: InMemoryTenantContext,
  overrides: Partial<RetentionExtensionRun> = {},
): RetentionExtensionRun {
  return {
    ctx,
    lease: { assert_held: () => undefined },
    owner: OWNER,
    extension: {
      policy: { mode: 'GOVERNANCE', retain_until: UNTIL },
      locked_keys: new Set(['manifest']),
    },
    force_full: false,
    should_interrupt: () => false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

describe('extend_snapshot_retention', () => {
  it('extends each reused object once and skips what the run wrote itself', async () => {
    const bucket = await bucket_with('manifest', 'a', 'b');

    const outcome = await extend_snapshot_retention(run_on(bucket), SNAPSHOT);

    expect(outcome).toEqual({
      report: { extended: 2, already_sufficient: 0, failed: 0, checked_all_content: true },
    });
    expect(bucket.retention_of('a')?.retain_until.toISOString()).toBe(UNTIL);
    expect(bucket.retention_of('manifest')).toBeUndefined();
  });

  it('looks only at added content when the previous snapshot is covered', async () => {
    const bucket = await bucket_with('manifest', 'a', 'b');
    const first = { ...SNAPSHOT, snapshot_id: 'snap-1', previous_snapshot_id: undefined };
    await extend_snapshot_retention(run_on(bucket), { ...first, content: async () => ['a'] });
    const read = vi.fn(bucket.ctx.storage.read_retention!);
    Object.assign(bucket.ctx.storage, { read_retention: read });

    const { report } = await extend_snapshot_retention(run_on(bucket), SNAPSHOT);

    expect(report).toMatchObject({ extended: 1, checked_all_content: false });
    expect(read.mock.calls).toEqual([['b']]);
  });

  it('does not rewrite a coverage record that already says the same', async () => {
    const bucket = await bucket_with('manifest', 'a', 'b');
    await extend_snapshot_retention(run_on(bucket), SNAPSHOT);
    const put = vi.spyOn(bucket.ctx.storage, 'put');
    const quiet = { ...SNAPSHOT, previous_snapshot_id: 'snap-2', added_content: async () => [] };

    await extend_snapshot_retention(run_on(bucket), quiet);

    expect(put).not.toHaveBeenCalled();
  });

  it('leaves no coverage record when an object failed', async () => {
    const bucket = await bucket_with('manifest', 'a');

    const outcome = await extend_snapshot_retention(run_on(bucket), SNAPSHOT);

    expect(outcome.report).toMatchObject({ extended: 1, failed: 1 });
    expect(outcome.problem).toMatch(/^1 object\(s\) .* NoSuchKey/);
    expect(bucket.keys()).not.toContain(retention_coverage_key(OWNER));
  });

  it.each([
    [
      'is lost',
      { lease: { assert_held: () => fail_with('the lease was lost') } },
      /lease was lost/,
    ],
    ['is interrupted', { should_interrupt: () => true }, /interrupted/],
  ] as const)(
    'reports a problem instead of rejecting when the run %s',
    async (_, overrides, reason) => {
      const bucket = await bucket_with('manifest', 'a', 'b');

      const outcome = await extend_snapshot_retention(run_on(bucket, overrides), SNAPSHOT);

      expect(outcome.problem).toMatch(reason);
      expect(bucket.keys()).not.toContain(retention_coverage_key(OWNER));
    },
  );

  it('reports a problem when the references cannot be read', async () => {
    const bucket = await bucket_with('manifest');
    const unreadable = { ...SNAPSHOT, content: async () => fail_with('the shard is damaged') };

    const outcome = await extend_snapshot_retention(run_on(bucket), unreadable);

    expect(outcome.problem).toMatch(/may not all be locked .*the shard is damaged/);
  });

  it('has nothing to do for an owner without a snapshot', async () => {
    const outcome = await extend_snapshot_retention(run_on(await bucket_with()), undefined);

    expect(outcome.problem).toBeUndefined();
    expect(outcome.report).toMatchObject({ extended: 0, failed: 0 });
  });
});

describe('with_retention_extension', () => {
  const result = { snapshot: 's', summary: { errors: ['earlier'], healthy: true, warnings: [] } };
  const report = { extended: 0, already_sufficient: 0, failed: 1, checked_all_content: true };

  it('returns the result of a run that did not ask for it unchanged', () => {
    expect(with_retention_extension(result, undefined)).toBe(result);
  });

  it('adds the counts, and a problem as an error of an unhealthy run', () => {
    expect(with_retention_extension(result, { report })).toEqual({
      ...result,
      retention_extension: report,
    });
    expect(with_retention_extension(result, { report, problem: 'refused' })).toEqual({
      snapshot: 's',
      retention_extension: report,
      summary: { errors: ['earlier', 'refused'], healthy: false, warnings: [] },
    });
  });
});

function fail_with(message: string): never {
  throw new Error(message);
}
