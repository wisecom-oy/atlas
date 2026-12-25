import type { HashedFolderRun, OutlookSnapshotIdSets } from '@wisecom/atlas-types';
import { split_hashed_ids } from '@/services/catalog/hashed-object-ids';
import { unknown_placement } from '@/services/catalog/snapshot-id-placement';

/**
 * The messages alive after each snapshot of a chain, from the snapshots' hashed ID sets, applied
 * oldest first. It is the rule of `SnapshotChainMerge` run the other way, so that one pass gives
 * the count at every snapshot.
 */
export class LiveMessageIndex {
  /** The hashed folder of each live message; undefined when any removal hides it. */
  private readonly _folders = new Map<string, string | undefined>();

  get size(): number {
    return this._folders.size;
  }

  /**
   * Moves forward by one newer snapshot. Its removals go first, so a message it both removed and
   * recorded, a move between folders, stays live.
   */
  apply(sets: OutlookSnapshotIdSets): void {
    const placement = sets.placement ?? unknown_placement(sets);
    const remove = (id: string, from: string | undefined): void => {
      const folder = this._folders.get(id);
      if (from === undefined || folder === undefined || folder === from) this._folders.delete(id);
    };
    for_each_placed(sets.removed_ids, placement.removed_runs, remove);
    for_each_placed(placement.repeated_removed_ids, placement.repeated_removed_runs, remove);
    for_each_placed(sets.object_ids, placement.object_runs, (id, folder) => {
      this._folders.set(id, folder);
    });
  }
}

/** Calls back with each hashed ID and the folder its run gives it. */
function for_each_placed(
  joined_ids: string,
  runs: readonly HashedFolderRun[],
  visit: (id: string, folder: string | undefined) => void,
): void {
  const ids = split_hashed_ids(joined_ids);
  let start = 0;
  for (const run of runs) {
    for (let i = start; i < start + run.count; i++) visit(ids[i]!, run.folder);
    start += run.count;
  }
}
