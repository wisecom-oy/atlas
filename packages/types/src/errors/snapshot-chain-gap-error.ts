import { UnreadableObjectsError } from '@/errors/atlas-errors';

/**
 * A snapshot builds on snapshots whose manifests are gone: a lifecycle rule, a delete outside
 * Atlas, a partial copy of the bucket, or `quarantine`. A restore would leave out what only those
 * recorded and bring back what they recorded as deleted, so it is refused (issue #1217). Nothing
 * stored is damaged, so there is nothing to quarantine.
 *
 * `unreadable_keys` holds the storage keys the missing manifests had.
 */
export class SnapshotChainGapError extends UnreadableObjectsError {
  /** The snapshots whose manifests are gone. */
  readonly missing_snapshot_ids: readonly string[];

  constructor(
    message: string,
    missing_snapshot_ids: readonly string[],
    missing_keys: readonly string[],
  ) {
    super(message, missing_keys);
    this.missing_snapshot_ids = missing_snapshot_ids;
  }
}
