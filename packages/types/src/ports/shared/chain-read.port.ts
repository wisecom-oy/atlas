/** How a restore or save treats a snapshot that builds on one whose manifest is gone. */
export interface ChainReadOptions {
  /**
   * Take what the remaining snapshots hold when a snapshot this one builds on is missing, instead
   * of refusing. The result is incomplete: items only the missing snapshot recorded are left out,
   * and items it recorded as deleted or changed come back in their older state. It names the
   * missing snapshots in `missing_snapshot_ids`. A damaged manifest is still refused.
   */
  readonly allow_incomplete?: boolean | undefined;
}

/** What an operation found out about the chain of the snapshot it read (issue #1217). */
export interface ChainReadReport {
  /**
   * The missing snapshots an `allow_incomplete` run went on without. The run is partial, and the
   * CLI exits 2. Absent when none is missing.
   */
  readonly missing_snapshot_ids?: string[] | undefined;
  /**
   * True when the chain holds a manifest that does not record what it builds on, because an older
   * release wrote it, or when a date range left its start out, so a missing snapshot could not be
   * ruled out. Not an error: the result is what every earlier release returned. Absent when the
   * whole chain was checked.
   */
  readonly chain_unverified?: true | undefined;
}
