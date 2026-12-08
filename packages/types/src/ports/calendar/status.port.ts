import type { OperationCost } from '@/domain/graph/cost';

/** One backed-up calendar's pending changes, read from its delta link without saving the new one. */
export interface CalendarStatus {
  readonly calendar_id: string;
  readonly calendar_name: string;
  /** False when the next backup has no delta link to resume and reads the calendar in full. */
  readonly has_backup: boolean;
  /** Events created or changed since the last backup. */
  readonly pending_new: number;
  /** Events deleted since the last backup. */
  readonly pending_removed: number;
  readonly is_up_to_date: boolean;
  /** `<ErrorClass>: <message>` when the delta peek failed; the calendar then reports not up to date. */
  readonly peek_error?: string | undefined;
}

export interface CalendarStatusResult {
  readonly owner_id: string;
  readonly last_backup_at: Date | undefined;
  readonly last_snapshot_id: string | undefined;
  /** Calendars a backup would read. Read-only calendars other than the default are not counted. */
  readonly total_calendars: number;
  readonly calendars: CalendarStatus[];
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

export interface CalendarStatusUseCase {
  /**
   * Peeks at each calendar's Graph delta to report whether a calendar backup is current, without
   * moving the sync checkpoint. Rejects with `AuthError` or `MailboxNotLicensedError` when Graph
   * refuses the peek.
   */
  check_calendar_status(tenant_id: string, mailbox_id: string): Promise<CalendarStatusResult>;
}
