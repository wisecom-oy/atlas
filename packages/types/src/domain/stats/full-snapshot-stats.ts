/**
 * What every Calendar or Contacts mailbox stats result reports about its snapshot history. Each
 * snapshot of these workloads is complete, so the content totals describe the newest snapshot
 * rather than a sum over all of them.
 */
export interface FullSnapshotHistoryStats {
  readonly owner_id: string;
  readonly snapshot_count: number;
  /** ISO timestamp of the oldest snapshot. Absent when the mailbox was never backed up. */
  readonly first_backup_at?: string | undefined;
  /** ISO timestamp of the newest snapshot. Absent when the mailbox was never backed up. */
  readonly latest_backup_at?: string | undefined;
  /** The newest snapshot, which the content totals describe. Absent when never backed up. */
  readonly latest_snapshot_id?: string | undefined;
  /** Wall-clock time spent in the pure aggregation step, in microseconds. */
  readonly aggregation_us: number;
}

/** One calendar's events in the newest snapshot. */
export interface CalendarStats {
  readonly calendar_id: string;
  readonly calendar_name: string;
  readonly event_count: number;
  /** Event bytes plus attachment bytes. */
  readonly total_size_bytes: number;
  readonly attachment_count: number;
  readonly attachment_size_bytes: number;
}

/** One calendar month of snapshots; the counts are those of the month's newest snapshot. */
export interface CalendarMonthlyBreakdown {
  readonly month: string;
  readonly snapshot_count: number;
  readonly event_count: number;
  readonly size_bytes: number;
}

/** One mailbox's Calendar backup statistics (#1056). */
export interface CalendarMailboxStats extends FullSnapshotHistoryStats {
  /** Events in the newest snapshot. */
  readonly total_events: number;
  /** Event bytes plus attachment bytes in the newest snapshot. */
  readonly total_size_bytes: number;
  readonly attachment_count: number;
  readonly attachment_size_bytes: number;
  /** Every calendar the newest snapshot recorded, including empty ones. */
  readonly calendars: CalendarStats[];
  readonly monthly_breakdown: CalendarMonthlyBreakdown[];
}

/** One contact folder's contacts in the newest snapshot. */
export interface ContactFolderStats {
  readonly folder_id: string;
  /**
   * The folder's path below the default Contacts folder, or for the default folder its display
   * name, which Outlook localises to the mailbox's language.
   */
  readonly folder_name: string;
  readonly contact_count: number;
  /** Contact bytes plus photo bytes. */
  readonly total_size_bytes: number;
  readonly photo_count: number;
  readonly photo_size_bytes: number;
}

/** One calendar month of snapshots; the counts are those of the month's newest snapshot. */
export interface ContactsMonthlyBreakdown {
  readonly month: string;
  readonly snapshot_count: number;
  readonly contact_count: number;
  readonly size_bytes: number;
}

/** One mailbox's Contacts backup statistics (#1056). */
export interface ContactsMailboxStats extends FullSnapshotHistoryStats {
  /** Contacts in the newest snapshot. */
  readonly total_contacts: number;
  /** Contact bytes plus photo bytes in the newest snapshot. */
  readonly total_size_bytes: number;
  readonly photo_count: number;
  readonly photo_size_bytes: number;
  /** Every folder the newest snapshot recorded, including empty ones. */
  readonly folders: ContactFolderStats[];
  readonly monthly_breakdown: ContactsMonthlyBreakdown[];
}
