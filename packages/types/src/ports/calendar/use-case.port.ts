import type { CalendarSnapshotManifest } from '@/domain/calendar/manifest';
import type { ManifestObjectLockPolicy } from '@/domain/outlook/manifest';
import type { CalendarSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type {
  BackupProgressReporter,
  NoSnapshotReason,
  ObjectLockRequest,
  RetentionExtensionReport,
} from '@/ports/backup/use-case.port';
import type {
  CalendarStoredAttachment,
  CalendarStoredEvent,
} from '@/ports/calendar/stored-item.port';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { VerificationOptions, VerificationResult } from '@/ports/verification/use-case.port';

export interface CalendarBackupOptions extends OperationControlOptions {
  /** Ignore stored delta links, re-read every calendar and write a snapshot even when nothing changed. */
  readonly force_full?: boolean | undefined;
  readonly object_lock_request?: ObjectLockRequest | undefined;
  /** CLI presenter hook; when absent the service reports progress nowhere. */
  readonly create_progress?:
    ((calendars: { name: string; total_items: number }[]) => BackupProgressReporter) | undefined;
}

export interface CalendarBackupSummary {
  readonly calendars_scanned: number;
  /**
   * Read-only calendars (Birthdays, read-only shares) that were not backed up. One the previous
   * snapshot holds is still read and not counted here.
   */
  readonly calendars_skipped: number;
  readonly events_changed: number;
  readonly events_removed: number;
  readonly objects_stored: number;
  readonly snapshot_created: boolean;
  /** Set only when a clean run created no snapshot. */
  readonly no_snapshot_reason?: NoSnapshotReason | undefined;
  /** Data the run knowingly left out, such as attachments that are not files, one line each. */
  readonly warnings: string[];
  /**
   * Attachments the stored events carry but the backup does not capture: each item or reference
   * attachment, and each recurrence exception that has attachments of its own. Clears `healthy`.
   */
  readonly attachments_skipped: number;
  readonly errors: string[];
  /** False when any event failed or any attachment was skipped. */
  readonly healthy: boolean;
  /**
   * Newer manifests that could not be read, by key. The run then read every calendar in full and
   * wrote a fresh snapshot instead of building on them (issue #631).
   */
  readonly unreadable_keys?: string[] | undefined;
}

export interface CalendarBackupResult {
  readonly mailbox_id: string;
  readonly snapshot: CalendarSnapshotManifest | undefined;
  /**
   * The Object Lock retention the run stamped on the backup objects it wrote: the mode and days it
   * requested, and the mode and retain-until instant it applied. Set whenever the run requested
   * retention, also when it created no snapshot; `snapshot.object_lock` holds the same when it did.
   * Absent when the run requested none, and when it was cancelled before it started (#987).
   */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  /** What the run did to reused objects; present when it asked for `extend_retention`. */
  readonly retention_extension?: RetentionExtensionReport | undefined;
  readonly interrupted: boolean;
  readonly summary: CalendarBackupSummary;
}

export interface CalendarRestoreOptions extends OperationControlOptions {
  readonly snapshot_id: string;
  /** Mailbox to restore into. Defaults to the source mailbox. */
  readonly target_mailbox_id?: string | undefined;
  /**
   * Restore only these events, by the `event_id` the snapshot records. A series master's ID brings
   * its exceptions and cancelled occurrences with it. Only calendars that hold a selected event are
   * mapped or created. Omitted, the whole snapshot is restored. An empty list, or a list none of
   * whose IDs the snapshot holds, rejects with NotFoundError before any Graph request.
   */
  readonly event_ids?: readonly string[] | undefined;
}

export interface CalendarRestoreResult {
  readonly snapshot_id: string;
  readonly events_restored: number;
  /** Events left alone because the target calendar already holds them. */
  readonly events_skipped: number;
  readonly calendars_created: number;
  readonly errors: string[];
  readonly interrupted: boolean;
  /**
   * `event_ids` values the snapshot does not hold while other values matched. The run is partial,
   * and the CLI exits 2. Absent when every value matched or no `event_ids` were given.
   */
  readonly unmatched_event_ids?: string[] | undefined;
}

export interface CalendarBackupUseCase {
  /** Backs up one mailbox's calendars incrementally. */
  backup_calendar(
    tenant_id: string,
    mailbox_id: string,
    options?: CalendarBackupOptions,
  ): Promise<CalendarBackupResult>;
}

export interface CalendarRestoreUseCase {
  /** Restores a calendar snapshot into the source or a target mailbox without re-inviting attendees. */
  restore_calendar(
    tenant_id: string,
    mailbox_id: string,
    options: CalendarRestoreOptions,
  ): Promise<CalendarRestoreResult>;
}

export interface CalendarCatalogUseCase {
  /** Lists a mailbox's calendar snapshots, newest first. */
  list_calendar_snapshots(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarSnapshotManifest[]>;

  /** Lists a mailbox's calendar snapshots from its summary index, newest first (#727). */
  list_calendar_snapshot_summaries(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarSnapshotSummary[]>;

  /**
   * Reads one snapshot's manifest, and no other. Reads storage only.
   *
   * @throws NotFoundError when the mailbox has no snapshot with this ID.
   * @throws UnreadableObjectsError naming the key when the manifest is damaged.
   */
  get_calendar_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<CalendarSnapshotManifest>;

  /**
   * Reads one stored event of a snapshot. Reads storage only.
   *
   * @throws NotFoundError when the snapshot or the event in it does not exist.
   * @throws UnreadableObjectsError naming the key when the stored event is damaged.
   */
  read_event(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    event_id: string,
  ): Promise<CalendarStoredEvent>;

  /**
   * Reads one captured file attachment of a stored event. Reads storage only.
   *
   * @throws NotFoundError when the snapshot, the event, or the attachment does not exist.
   * @throws UnreadableObjectsError naming the key when the stored attachment is damaged.
   */
  read_event_attachment(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    event_id: string,
    attachment_id: string,
  ): Promise<CalendarStoredAttachment>;
}

export interface CalendarVerificationUseCase {
  /** Verifies every object a calendar snapshot references. */
  verify_calendar_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    options?: VerificationOptions,
  ): Promise<VerificationResult>;
}

export interface CalendarDeletionUseCase {
  /** Deletes all backed-up calendar data for a mailbox. */
  delete_mailbox_data(tenant_id: string, mailbox_id: string): Promise<DeletionResult>;

  /** Deletes one calendar snapshot manifest. Shared content objects are kept. */
  delete_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<DeletionResult>;
}
