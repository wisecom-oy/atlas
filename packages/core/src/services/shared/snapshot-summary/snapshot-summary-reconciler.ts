import type { SnapshotSummary, TenantContext } from '@wisecom/atlas-types';
import { snapshot_id_of_key } from '@/services/shared/snapshot-manifests/snapshot-chain-check';
import { read_each_readable } from '@/services/shared/stored-objects/readable-object-listing';
import {
  newest_summaries_first,
  type SnapshotSummaryLayout,
} from '@/services/shared/snapshot-summary/snapshot-summary-layout';

const ROWLESS_MANIFEST_READ_CONCURRENCY = 8;

/** An owner's snapshots after reconciling the summary rows with the manifest keys in storage. */
export interface ReconciledSnapshotSummaries<T> {
  /** One row per listed manifest that could be read or had a row, newest first. */
  readonly summaries: T[];
  /** Listed manifests that had no row and could not be read. */
  readonly unreadable_keys: string[];
  /** Listed manifests that had no row, each of which was decrypted to build one. */
  readonly rowless_count: number;
}

/**
 * Reconciles recorded summary rows with the manifest keys a listing found (#625).
 *
 * The listing decides which snapshots exist. A key with a row is answered from the row. A key
 * without one, left by a summary write that failed, a bucket copied outside Atlas, or data written before the index
 * existed, is decrypted and summarised. A row whose key is gone, after a delete, quarantine or
 * lifecycle expiry, is dropped. A stale summary therefore costs reads, never a wrong answer.
 *
 * A row built here loses a `builds_on` whose snapshot is not listed. A manifest keeps that link when
 * a prune of 7.6.1 or earlier folds the snapshot in and removes it, so without the row it does not
 * prove a gap, and a healthy snapshot would be refused (issue #1217).
 */
export async function reconcile_snapshot_summaries<TManifest, TSummary extends SnapshotSummary>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
  manifest_keys: readonly string[],
  recorded: readonly TSummary[],
): Promise<ReconciledSnapshotSummaries<TSummary>> {
  const current = recorded.filter((summary) => layout.is_current?.(summary) ?? true);
  const recorded_by_key = new Map(current.map((summary) => [summary.manifest_key, summary]));
  const listed = new Set(manifest_keys);
  const kept = [...listed].flatMap((key) => recorded_by_key.get(key) ?? []);
  const rowless = [...listed].filter((key) => !recorded_by_key.has(key));
  const listed_ids = new Set([...listed].map(snapshot_id_of_key));
  const read = await read_each_readable(
    rowless,
    async (key) => {
      const manifest = await layout.read_manifest(ctx, key);
      if (manifest === undefined) return undefined;
      return without_unlisted_link(layout.summarize(manifest, key), listed_ids);
    },
    ROWLESS_MANIFEST_READ_CONCURRENCY,
  );
  return {
    summaries: newest_summaries_first([...kept, ...read.items]),
    unreadable_keys: read.unreadable_keys,
    rowless_count: rowless.length,
  };
}

/** The row without its `builds_on` when that names a snapshot whose manifest is not listed. */
function without_unlisted_link<T extends SnapshotSummary>(
  summary: T,
  listed_ids: ReadonlySet<string>,
): T {
  const { builds_on, ...row } = summary;
  if (typeof builds_on !== 'string' || listed_ids.has(builds_on)) return summary;
  return row as T;
}
