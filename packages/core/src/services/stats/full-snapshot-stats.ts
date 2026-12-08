import type {
  FullSnapshotHistoryStats,
  SnapshotSummary,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import {
  with_mailbox,
  type FullSnapshotCatalogManifests,
} from '@/services/catalog/full-snapshot-catalog';
import type { FullSnapshotManifest } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';
import { with_aggregation_time } from '@/services/stats/aggregation-timer';
import { require_every_summary } from '@/services/stats/require-every-summary';
import { to_month_key } from '@/services/stats/stats-aggregator';

/**
 * The manifest repository reads Calendar or Contacts stats make; both repositories satisfy it. The
 * newest manifest is read at the key its summary row names, the key the index listing saw.
 */
export type FullSnapshotStatsManifests<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
> = Pick<FullSnapshotCatalogManifests<M, S>, 'list_snapshot_summaries'> & {
  read_manifest_at(ctx: TenantContext, storage_key: string): Promise<M | undefined>;
};

/** One Contacts or Calendar workload's stats source: its tenant contexts, manifests and name. */
export interface FullSnapshotStatsSource<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
> {
  readonly tenant_factory: TenantContextFactory;
  readonly manifests: FullSnapshotStatsManifests<M, S>;
  /** Workload name for error messages, e.g. `Calendar`. */
  readonly label: string;
}

/** One calendar month of snapshots: how many, and the item count and size of the newest. */
export interface FullSnapshotMonth {
  readonly month: string;
  readonly snapshot_count: number;
  readonly item_count: number;
  readonly size_bytes: number;
}

/** What a workload aggregates: the history the summary rows give, and the newest manifest. */
export interface FullSnapshotStatsInput<M> {
  readonly history: Omit<FullSnapshotHistoryStats, 'aggregation_us'>;
  readonly months: FullSnapshotMonth[];
  /** The newest snapshot's manifest; undefined when the mailbox was never backed up. */
  readonly newest: M | undefined;
}

/**
 * Reads one mailbox's Calendar or Contacts stats: its summary index for the history and its newest
 * manifest for the content totals, on a read-only context it closes afterwards. Every snapshot is
 * complete, so the newest one describes all the mailbox holds and no older manifest is decrypted.
 * A newest manifest without a summary row is decrypted twice: once by the listing to build its
 * row, and once here for its entries.
 *
 * @throws UnreadableObjectsError naming each rowless manifest that could not be read, or the
 *   newest manifest when it is damaged.
 * @throws NotFoundError when the newest manifest was removed after the index listed it.
 */
export async function read_full_snapshot_stats<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
  R,
>(
  source: FullSnapshotStatsSource<M, S>,
  tenant_id: string,
  mailbox_id: string,
  aggregate: (input: FullSnapshotStatsInput<M>) => R,
): Promise<R & { aggregation_us: number }> {
  return with_mailbox(source.tenant_factory, tenant_id, mailbox_id, async (ctx, owner_id) => {
    const listing = await source.manifests.list_snapshot_summaries(ctx, owner_id);
    const summaries = require_every_summary(listing, source.label);
    const newest_row = newest_summary(summaries);
    const newest =
      newest_row === undefined
        ? undefined
        : await read_newest_manifest(ctx, source, owner_id, newest_row);
    return with_aggregation_time(() =>
      aggregate({
        history: summarize_snapshot_history(owner_id, summaries),
        months: summarize_snapshot_months(summaries),
        newest,
      }),
    );
  });
}

/** Reads the manifest of the newest row, which must exist because the index just listed it. */
async function read_newest_manifest<M extends FullSnapshotManifest, S extends SnapshotSummary>(
  ctx: TenantContext,
  source: FullSnapshotStatsSource<M, S>,
  owner_id: string,
  row: S,
): Promise<M> {
  const manifest = await source.manifests.read_manifest_at(ctx, row.manifest_key);
  if (manifest === undefined) {
    throw new NotFoundError(
      `${source.label} snapshot ${row.snapshot_id} of mailbox ${owner_id} was removed while ` +
        'stats read it; run stats again',
    );
  }
  return manifest;
}

/** The snapshot count, the first and latest backup, and the newest snapshot's ID. */
export function summarize_snapshot_history(
  owner_id: string,
  summaries: readonly SnapshotSummary[],
): Omit<FullSnapshotHistoryStats, 'aggregation_us'> {
  const newest = newest_summary(summaries);
  const oldest = oldest_summary(summaries);
  if (newest === undefined || oldest === undefined) return { owner_id, snapshot_count: 0 };
  return {
    owner_id,
    snapshot_count: summaries.length,
    first_backup_at: oldest.created_at.toISOString(),
    latest_backup_at: newest.created_at.toISOString(),
    latest_snapshot_id: newest.snapshot_id,
  };
}

/**
 * Groups the snapshots by calendar month, oldest month first. A month reports the item count and
 * size of its newest snapshot: summing complete snapshots would count unchanged items once per run.
 */
export function summarize_snapshot_months(
  summaries: readonly SnapshotSummary[],
): FullSnapshotMonth[] {
  const months = new Map<string, { snapshot_count: number; newest: SnapshotSummary }>();
  for (const summary of summaries) {
    const key = to_month_key(summary.created_at);
    const month = months.get(key);
    if (month === undefined) {
      months.set(key, { snapshot_count: 1, newest: summary });
      continue;
    }
    month.snapshot_count += 1;
    if (is_newer(summary, month.newest)) month.newest = summary;
  }
  return [...months.entries()]
    .map(([month, { snapshot_count, newest }]) => ({
      month,
      snapshot_count,
      item_count: newest.entry_count,
      size_bytes: newest.total_size_bytes,
    }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

/** The newest row by `created_at`, without relying on the listing's order. */
function newest_summary<S extends SnapshotSummary>(summaries: readonly S[]): S | undefined {
  let newest: S | undefined;
  for (const summary of summaries) {
    if (newest === undefined || is_newer(summary, newest)) newest = summary;
  }
  return newest;
}

/** The oldest row by `created_at`. */
function oldest_summary<S extends SnapshotSummary>(summaries: readonly S[]): S | undefined {
  let oldest: S | undefined;
  for (const summary of summaries) {
    if (oldest === undefined || is_newer(oldest, summary)) oldest = summary;
  }
  return oldest;
}

function is_newer(candidate: SnapshotSummary, current: SnapshotSummary): boolean {
  return candidate.created_at.getTime() > current.created_at.getTime();
}
