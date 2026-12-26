/**
 * How the manifest of an Outlook, OneDrive or SharePoint snapshot says what its restore needs
 * besides itself. Such a manifest holds one run's changes, so a restore folds the older ones into
 * it, and only this says that one of them is gone (issue #1217).
 */
export interface SnapshotChainLink {
  /**
   * The snapshot this one was built on, which its restore cannot do without. `null` marks the
   * start of a chain: the manifest holds everything the backup held at that point, so no older
   * snapshot is needed. Absent when the chain is not recorded: on manifests written by 7.6.1 and earlier,
   * and on the baseline a prune made of a chain that contains one.
   */
  readonly builds_on?: string | null | undefined;
  /**
   * What the snapshot and those it builds on captured: `*` for the whole mailbox, drive or site,
   * `folder:<selector>` for a run limited to a folder, and `junk` and `recoverable` for those
   * Outlook folders. A run that reads less cannot make up for a lost snapshot. Absent when
   * unknown.
   */
  readonly captured_scopes?: string[] | undefined;
  /**
   * Snapshots a prune folded into this baseline and removed although a newer snapshot still names
   * one in `builds_on`, as happens after a clock ran backwards. They are not missing.
   */
  readonly replaced_snapshot_ids?: string[] | undefined;
}
