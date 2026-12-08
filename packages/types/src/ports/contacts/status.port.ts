import type { OperationCost } from '@/domain/graph/cost';

/** One contact folder's pending changes, read from its delta link without saving the new one. */
export interface ContactFolderStatus {
  readonly folder_id: string;
  /** The folder's path below the default Contacts folder, or `Contacts` for the default folder. */
  readonly folder_name: string;
  /** False when the next backup has no delta link to resume and reads the folder in full. */
  readonly has_backup: boolean;
  /** Contacts created or changed since the last backup. */
  readonly pending_new: number;
  /** Contacts deleted since the last backup. */
  readonly pending_removed: number;
  readonly is_up_to_date: boolean;
  /** `<ErrorClass>: <message>` when the delta peek failed; the folder then reports not up to date. */
  readonly peek_error?: string | undefined;
}

export interface ContactsStatusResult {
  readonly owner_id: string;
  readonly last_backup_at: Date | undefined;
  readonly last_snapshot_id: string | undefined;
  readonly total_folders: number;
  readonly folders: ContactFolderStatus[];
  readonly is_up_to_date: boolean;
  readonly total_pending_changes: number;
  /**
   * Snapshot manifests that could not be read, by storage key. `last_snapshot_id` is then the
   * newest readable snapshot. Present only when a manifest was skipped (issue #631).
   */
  readonly unreadable_keys?: string[] | undefined;
  /** Graph API cost for this operation. Present when called via the SDK; absent via CLI. */
  readonly graph_cost?: OperationCost;
}

export interface ContactsStatusUseCase {
  /**
   * Peeks at each contact folder's Graph delta to report whether a contacts backup is current,
   * without moving the sync checkpoint. Rejects with `AuthError` or `MailboxNotLicensedError` when
   * Graph refuses the peek.
   */
  check_contacts_status(tenant_id: string, mailbox_id: string): Promise<ContactsStatusResult>;
}
