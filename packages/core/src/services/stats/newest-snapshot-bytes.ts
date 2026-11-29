/** What the logical size of a workload whose snapshots are complete reads from each snapshot. */
export interface CompleteSnapshotSize {
  /** The mailbox or team the snapshot belongs to. */
  readonly owner_id: string;
  readonly created_at: Date;
  readonly size_bytes: number;
}

/**
 * Sums the size of each owner's newest snapshot. A Contacts or Calendar manifest, and a Teams
 * snapshot index, describes everything the owner held at that run, and an unchanged item points
 * at the same stored object as the run before. Summing every snapshot would count unchanged data
 * once per backup, so a static team would seem to grow with each run (#990).
 */
export function sum_newest_snapshot_bytes(snapshots: Iterable<CompleteSnapshotSize>): number {
  const newest = new Map<string, CompleteSnapshotSize>();
  for (const snapshot of snapshots) {
    const current = newest.get(snapshot.owner_id);
    if (current === undefined || snapshot.created_at.getTime() > current.created_at.getTime()) {
      newest.set(snapshot.owner_id, snapshot);
    }
  }
  let total = 0;
  for (const snapshot of newest.values()) total += snapshot.size_bytes;
  return total;
}
