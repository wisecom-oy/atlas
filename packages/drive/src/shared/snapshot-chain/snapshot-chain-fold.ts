/**
 * Folds a chain of drive delta manifests into one point-in-time view.
 *
 * OneDrive and SharePoint back up incrementally: a snapshot manifest lists only the items that
 * changed in that run. Restoring, exporting or verifying a single manifest therefore covers only
 * the last delta and silently ignores everything carried over from earlier runs (issue #173).
 * Outlook has always folded its chain; these helpers give the drive workloads the same semantics.
 */

/** The shape both drive manifests share: entries keyed by drive item id. */
export interface ChainFoldManifest<Entry> {
  readonly snapshot_id: string;
  readonly entries: readonly Entry[];
}

/** One folded entry, tagged with the snapshot that actually recorded it. */
export interface DriveChainEntry<Entry> {
  readonly snapshot_id: string;
  readonly entry: Entry;
}

/**
 * Reduces a chain, added newest first, to the newest state of every file, holding no manifest
 * longer than it takes to add it.
 *
 * A file keeps the first entry seen, which is its newest version. Tombstones are entries like any
 * other: a file whose newest entry is a deletion stays in the result carrying `change_type:
 * 'deleted'`, so the existing restore and export filters skip it instead of resurrecting a file the
 * user removed. Callers that need only the entries map over `.entry`.
 */
export class DriveSnapshotFold<Entry extends { readonly file_id: string }> {
  readonly entries: DriveChainEntry<Entry>[] = [];
  private readonly _seen = new Set<string>();

  /** Adds the next manifest of the chain: the target first, then each older one. */
  add({ snapshot_id, entries }: ChainFoldManifest<Entry>): void {
    for (const entry of entries) {
      if (this._seen.has(entry.file_id)) continue;
      this._seen.add(entry.file_id);
      this.entries.push({ snapshot_id, entry });
    }
  }
}

/** Folds a whole newest-first chain at once; see {@link DriveSnapshotFold}. */
export function fold_drive_snapshot_chain<Entry extends { readonly file_id: string }>(
  manifests: readonly ChainFoldManifest<Entry>[],
): DriveChainEntry<Entry>[] {
  const fold = new DriveSnapshotFold<Entry>();
  for (const manifest of manifests) fold.add(manifest);
  return fold.entries;
}
