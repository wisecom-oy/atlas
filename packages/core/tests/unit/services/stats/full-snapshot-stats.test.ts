import { describe, expect, it, vi } from 'vitest';
import {
  NotFoundError,
  UnreadableObjectsError,
  type ReadableSnapshotSummaries,
  type SnapshotSummary,
  type TenantContext,
  type TenantContextFactory,
} from '@wisecom/atlas-types';
import { readable_summaries } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import {
  read_full_snapshot_stats,
  summarize_snapshot_history,
  summarize_snapshot_months,
  type FullSnapshotStatsInput,
  type FullSnapshotStatsManifests,
} from '@/services/stats/full-snapshot-stats';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

interface FakeManifest {
  readonly mailbox_id: string;
  readonly snapshot_id: string;
  readonly created_at: string;
}

function key_of(snapshot_id: string): string {
  return `calendar/manifests/${MAILBOX}/${snapshot_id}.json`;
}

function row(snapshot_id: string, created_at: string, entry_count = 1, size = 10): SnapshotSummary {
  return {
    snapshot_id,
    created_at: new Date(created_at),
    manifest_key: key_of(snapshot_id),
    entry_count,
    total_size_bytes: size,
  };
}

/** A read-only tenant factory whose write-mode `create` fails, plus the context it hands out. */
function readonly_factory() {
  const ctx = { destroy: vi.fn() } as unknown as TenantContext;
  const factory: TenantContextFactory = {
    create: () => Promise.reject(new Error('stats opened storage for writing')),
    create_readonly: vi.fn(async () => ctx),
    create_storage_only: () => Promise.reject(new Error('not expected')),
  };
  return { ctx, factory };
}

function rig(listing: ReadableSnapshotSummaries<SnapshotSummary>, manifest?: FakeManifest) {
  const { ctx, factory } = readonly_factory();
  const manifests: FullSnapshotStatsManifests<FakeManifest, SnapshotSummary> = {
    list_snapshot_summaries: vi.fn(async () => listing),
    read_manifest_at: vi.fn(async () => manifest),
  };
  const aggregate = vi.fn((input: FullSnapshotStatsInput<FakeManifest>) => ({ input }));
  const read = () =>
    read_full_snapshot_stats(
      { tenant_factory: factory, manifests, label: 'Calendar' },
      'tenant-1',
      MAILBOX.toUpperCase(),
      aggregate,
    );
  return { ctx, factory, manifests, aggregate, read };
}

describe('summarize_snapshot_history', () => {
  it('reports the first and latest backup and the newest snapshot, whatever the row order', () => {
    const rows = [
      row('s2', '2026-04-10T00:00:00Z'),
      row('s3', '2026-05-02T00:00:00Z'),
      row('s1', '2026-03-01T00:00:00Z'),
    ];

    expect(summarize_snapshot_history(MAILBOX, rows)).toEqual({
      owner_id: MAILBOX,
      snapshot_count: 3,
      first_backup_at: '2026-03-01T00:00:00.000Z',
      latest_backup_at: '2026-05-02T00:00:00.000Z',
      latest_snapshot_id: 's3',
    });
  });

  it('reports only a zero count for a mailbox never backed up', () => {
    expect(summarize_snapshot_history(MAILBOX, [])).toEqual({
      owner_id: MAILBOX,
      snapshot_count: 0,
    });
  });
});

describe('summarize_snapshot_months', () => {
  it('splits months on the UTC calendar month whatever the process time zone', () => {
    // Both instants fall on April 30 in New York, so a local-time month key would merge them.
    const original_tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const rows = [
        row('apr-end', '2026-04-30T23:30:00Z', 4, 400),
        row('may-start', '2026-05-01T00:30:00Z', 5, 500),
      ];

      expect(summarize_snapshot_months(rows)).toEqual([
        { month: '2026-04', snapshot_count: 1, item_count: 4, size_bytes: 400 },
        { month: '2026-05', snapshot_count: 1, item_count: 5, size_bytes: 500 },
      ]);
    } finally {
      restore_tz(original_tz);
    }
  });

  it("counts each month's snapshots and takes the items and size of its newest", () => {
    const rows = [
      row('may-2', '2026-05-20T00:00:00Z', 7, 700),
      row('apr-1', '2026-04-03T00:00:00Z', 4, 400),
      row('may-1', '2026-05-01T00:00:00Z', 6, 600),
      row('apr-2', '2026-04-28T00:00:00Z', 5, 500),
    ];

    expect(summarize_snapshot_months(rows)).toEqual([
      { month: '2026-04', snapshot_count: 2, item_count: 5, size_bytes: 500 },
      { month: '2026-05', snapshot_count: 2, item_count: 7, size_bytes: 700 },
    ]);
  });
});

describe('read_full_snapshot_stats', () => {
  it('reads the summary index and only the newest manifest, on a read-only context', async () => {
    const newest = { mailbox_id: MAILBOX, snapshot_id: 's2', created_at: '2026-05-02T00:00:00Z' };
    const h = rig(
      readable_summaries([row('s2', '2026-05-02T00:00:00Z'), row('s1', '2026-04-01T00:00:00Z')]),
      newest,
    );

    const result = await h.read();

    expect(h.manifests.list_snapshot_summaries).toHaveBeenCalledWith(h.ctx, MAILBOX);
    expect(h.manifests.read_manifest_at).toHaveBeenCalledTimes(1);
    expect(h.manifests.read_manifest_at).toHaveBeenCalledWith(h.ctx, key_of('s2'));
    expect(h.factory.create_readonly).toHaveBeenCalledWith('tenant-1');
    expect(h.ctx.destroy).toHaveBeenCalledTimes(1);
    expect(result.input.newest).toBe(newest);
    expect(result.input.history.latest_snapshot_id).toBe('s2');
    expect(result.input.months).toHaveLength(2);
    expect(result.aggregation_us).toBeGreaterThanOrEqual(0);
  });

  it('reads no manifest for a mailbox never backed up', async () => {
    const h = rig(readable_summaries([]));

    const result = await h.read();

    expect(h.manifests.read_manifest_at).not.toHaveBeenCalled();
    expect(result.input).toEqual({
      history: { owner_id: MAILBOX, snapshot_count: 0 },
      months: [],
      newest: undefined,
    });
  });

  it('raises UnreadableObjectsError naming a rowless manifest that could not be read', async () => {
    const damaged = key_of('s0');
    const h = rig({ summaries: [row('s1', '2026-04-01T00:00:00Z')], unreadable_keys: [damaged] });

    const error = await h.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(UnreadableObjectsError);
    expect((error as UnreadableObjectsError).unreadable_keys).toEqual([damaged]);
    expect(h.manifests.read_manifest_at).not.toHaveBeenCalled();
    expect(h.aggregate).not.toHaveBeenCalled();
    expect(h.ctx.destroy).toHaveBeenCalledTimes(1);
  });

  it('lets the UnreadableObjectsError for a damaged newest manifest through', async () => {
    const h = rig(readable_summaries([row('s1', '2026-04-01T00:00:00Z')]));
    const damaged = new UnreadableObjectsError('The Calendar manifest does not decrypt', ['k']);
    vi.mocked(h.manifests.read_manifest_at).mockRejectedValue(damaged);

    await expect(h.read()).rejects.toBe(damaged);
    expect(h.ctx.destroy).toHaveBeenCalledTimes(1);
  });

  it('raises NotFoundError when the newest manifest is gone after the index listed it', async () => {
    const h = rig(readable_summaries([row('s1', '2026-04-01T00:00:00Z')]));

    await expect(h.read()).rejects.toThrow(NotFoundError);
    await expect(h.read()).rejects.toThrow('Calendar snapshot s1');
  });
});

/** Puts `process.env.TZ` back as it was, deleting it when it was unset. */
function restore_tz(tz: string | undefined): void {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
}
