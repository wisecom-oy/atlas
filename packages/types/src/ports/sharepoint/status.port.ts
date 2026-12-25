export interface SharePointLibraryStatus {
  readonly drive_id: string;
  readonly drive_name: string;
  readonly has_backup: boolean;
  /**
   * File changes the next backup would process. Folders are not counted, as backup skips them. With
   * `full_read_pending` it counts the files the library holds now instead.
   */
  readonly pending_changes: number;
  /** Files of this library in the failed-item ledger, awaiting retry or permanently skipped. */
  readonly failed_items: number;
  /**
   * The saved sync link cannot be resumed, so status listed the library in full, as the next backup
   * does. Such a listing names no deletions, so the library is not up to date. False without a saved
   * link, which `has_backup` reports.
   */
  readonly full_read_pending?: boolean;
  /**
   * Graph rejected the saved sync link as expired. `full_read_pending` is then true as well; it is
   * true on its own when the link was saved by an Atlas version that requested fewer fields.
   */
  readonly checkpoint_expired?: boolean;
  readonly is_up_to_date: boolean;
  /** `<ErrorClass>: <message>` when the delta peek failed; the library then reports not up to date. */
  readonly peek_error?: string | undefined;
}

export interface SharePointStatusResult {
  readonly site_id: string;
  readonly last_backup_at: Date | undefined;
  readonly last_snapshot_id: string | undefined;
  readonly total_libraries: number;
  readonly libraries: SharePointLibraryStatus[];
  readonly is_up_to_date: boolean;
  readonly total_pending_changes: number;
  /** Every entry in the failed-item ledger. Any entry means the backup is not up to date. */
  readonly total_failed_items: number;
  /**
   * Snapshot manifests that could not be read, by storage key. `last_snapshot_id` is then the
   * newest readable snapshot. Present only when a manifest was skipped (issue #631).
   */
  readonly unreadable_keys?: string[] | undefined;
}

export interface SharePointStatusUseCase {
  /**
   * Peeks at Graph delta state and the failed-item ledger to report whether a SharePoint backup is
   * current. Rejects with `AuthError` when Graph refuses the peek.
   */
  check_sharepoint_status(tenant_id: string, site_id: string): Promise<SharePointStatusResult>;
}
