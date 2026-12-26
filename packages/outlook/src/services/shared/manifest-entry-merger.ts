import type { Manifest, ManifestEntry } from '@wisecom/atlas-types';
import { SnapshotChainMerge } from '@/services/shared/snapshot-chain-merge';

/**
 * Filters manifests, or their summary rows, to those whose created_at falls within the date range.
 * Both boundaries are inclusive. Undefined means unbounded.
 */
export function filter_manifests_by_date<T extends Pick<Manifest, 'created_at'>>(
  manifests: readonly T[],
  start_date?: Date,
  end_date?: Date,
): T[] {
  return manifests.filter((m) => {
    const ts = m.created_at.getTime();
    if (start_date && ts < start_date.getTime()) return false;
    if (end_date && ts > end_date.getTime() + 86_400_000 - 1) return false;
    return true;
  });
}

/**
 * Merges the entries of `manifests`, sorted newest first, into one entry per live message: its
 * newest, unless a newer manifest recorded the message as gone from where that entry has it. See
 * `SnapshotChainMerge` for the rule.
 *
 * `older` are the mailbox's manifests before the first ones merged, newest first, when a date range
 * left them out. They add no message, only where the merged ones were before.
 */
export function merge_snapshot_entries(
  manifests: readonly Manifest[],
  older: readonly Manifest[] = [],
): ManifestEntry[] {
  const merge = new SnapshotChainMerge();
  for (const manifest of manifests) merge.add(manifest);
  for (const manifest of older) merge.add_location_history(manifest);
  return merge.entries();
}
