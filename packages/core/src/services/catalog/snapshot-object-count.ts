import type { OutlookSnapshotSummary } from '@wisecom/atlas-types';
import {
  apply_id_sets,
  inline_id_sets,
  oldest_first,
} from '@/services/catalog/outlook-chain-counts';

/**
 * Counts the live objects of one mailbox's snapshots, given newest first: the number of entries
 * `merge_snapshot_entries` returns for the same manifests. That is the newest row's
 * `chain_object_count`; rows written before #921 have none and are counted from their hashed IDs,
 * whose 96-bit hash makes an under-counting collision negligible.
 */
export function count_merged_objects(newest_first: readonly OutlookSnapshotSummary[]): number {
  const head = newest_first[0];
  if (head === undefined) return 0;
  return (
    head.chain_object_count ?? count_objects_by_snapshot(newest_first).get(head.snapshot_id) ?? 0
  );
}

/**
 * Counts the objects each snapshot's chain holds, keyed by snapshot ID: the snapshot plus every
 * older one, the set `verify`, `restore -s` and `save -s` read (issue #711). Rows carry the count
 * since #921; older rows are counted in one pass from the oldest, so the cost grows with the IDs
 * recorded, not with snapshots times IDs.
 */
export function count_objects_by_snapshot(
  summaries: readonly OutlookSnapshotSummary[],
): Map<string, number> {
  const counts = new Map<string, number>();
  if (summaries.every((summary) => summary.chain_object_count !== undefined)) {
    for (const summary of summaries) counts.set(summary.snapshot_id, summary.chain_object_count!);
    return counts;
  }
  const live = new Set<string>();
  for (const summary of oldest_first(summaries)) {
    const sets = inline_id_sets(summary);
    if (sets !== undefined) apply_id_sets(live, sets);
    counts.set(summary.snapshot_id, summary.chain_object_count ?? live.size);
  }
  return counts;
}
