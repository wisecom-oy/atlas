import type { CalendarSnapshotManifest } from '@/domain/calendar/manifest';
import type { CalendarSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type {
  CalendarBackupOptions,
  CalendarBackupResult,
  CalendarRestoreOptions,
  CalendarRestoreResult,
} from '@/ports/calendar/use-case.port';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type { VerificationOptions, VerificationResult } from '@/ports/verification/use-case.port';
import type { SdkOperationOptions } from '@/ports/atlas/progress-event.port';
import type { TargetTenantOption } from '@/ports/atlas/tenant.port';
import type {
  CalendarStoredAttachment,
  CalendarStoredEvent,
} from '@/ports/calendar/stored-item.port';
import type { CalendarSaveOptions, CalendarSaveResult } from '@/ports/calendar/save.port';
import type { CalendarStatusResult } from '@/ports/calendar/status.port';
import type { CalendarMailboxStats } from '@/domain/stats/full-snapshot-stats';
import type {
  ReferencedContentSdkOptions,
  ReferencedContentSdkResult,
  SnapshotPruneSdkOptions,
  SnapshotPruneSdkResult,
} from '@/ports/retention/api.port';
import type { Camelize } from '@/public/case-convert';
import type { SdkQuarantineResult } from '@/ports/storage/quarantine.port';

export type CalendarSdkBackupOptions = Camelize<
  Omit<CalendarBackupOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type CalendarSdkRestoreOptions = Camelize<
  Omit<CalendarRestoreOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions &
  TargetTenantOption;
export type CalendarSdkVerificationOptions = Camelize<
  Omit<VerificationOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;

export type CalendarSdkBackupResult = Camelize<CalendarBackupResult>;
export type CalendarSdkRestoreResult = Camelize<CalendarRestoreResult>;
export type CalendarSdkVerificationResult = Camelize<VerificationResult>;
export type CalendarSdkSnapshotManifest = Camelize<CalendarSnapshotManifest>;
export type CalendarSdkSnapshotSummary = Camelize<CalendarSnapshotSummary>;
export type CalendarSdkDeletionResult = Camelize<DeletionResult>;
export type CalendarSdkStoredEvent = Camelize<CalendarStoredEvent>;
export type CalendarSdkStoredAttachment = Camelize<CalendarStoredAttachment>;
export type CalendarSdkSaveOptions = Camelize<
  Omit<CalendarSaveOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type CalendarSdkSaveResult = Camelize<CalendarSaveResult>;
export type CalendarSdkStatusResult = Camelize<CalendarStatusResult>;
export type CalendarSdkStats = Camelize<CalendarMailboxStats>;

/** Mailbox arguments accept an Entra object ID or a mail address. */
export interface CalendarApi {
  backup(mailbox: string, options?: CalendarSdkBackupOptions): Promise<CalendarSdkBackupResult>;
  restore(mailbox: string, options: CalendarSdkRestoreOptions): Promise<CalendarSdkRestoreResult>;
  verify(
    mailbox: string,
    snapshotId: string,
    options?: CalendarSdkVerificationOptions,
  ): Promise<CalendarSdkVerificationResult>;
  listSnapshots(mailbox: string): Promise<CalendarSdkSnapshotManifest[]>;
  /**
   * Returns one snapshot's manifest, the same object `listSnapshots` returns for that ID, reading
   * only that manifest. Reads storage only and makes no Graph request. Rejects with `NotFoundError`
   * for an ID the mailbox has no snapshot for and `UnreadableObjectsError` for a damaged manifest.
   */
  getSnapshot(mailbox: string, snapshotId: string): Promise<CalendarSdkSnapshotManifest>;
  /** Lists a mailbox's snapshots from its summary index, without entries (#727). */
  listSnapshotSummaries(mailbox: string): Promise<CalendarSdkSnapshotSummary[]>;
  deleteMailboxData(mailbox: string): Promise<CalendarSdkDeletionResult>;
  deleteSnapshot(mailbox: string, snapshotId: string): Promise<CalendarSdkDeletionResult>;
  /**
   * Reads one stored event of a snapshot, for an ID `listSnapshots` returned. Reads storage only
   * and makes no Graph request. Rejects with `NotFoundError` for an event the snapshot does not
   * hold and `UnreadableObjectsError` for a damaged one.
   */
  readEvent(mailbox: string, snapshotId: string, eventId: string): Promise<CalendarSdkStoredEvent>;
  /** Reads one captured file attachment of a stored event, with its bytes. */
  readEventAttachment(
    mailbox: string,
    snapshotId: string,
    eventId: string,
    attachmentId: string,
  ): Promise<CalendarSdkStoredAttachment>;
  /**
   * Exports one snapshot as a zip: one iCalendar file per calendar, the stored JSON, attachments, and `calendar.json`.
   * Reads storage only and makes no Graph request.
   */
  save(mailbox: string, options: CalendarSdkSaveOptions): Promise<CalendarSdkSaveResult>;
  /**
   * Removes the mailbox's snapshots created before `options.before` and the content no kept snapshot
   * references. The newest snapshot is always kept, and each kept one stays complete, so no
   * baseline is written and the next backup stays incremental. See `OutlookApi.pruneSnapshots`.
   */
  pruneSnapshots(
    mailbox: string,
    options: SnapshotPruneSdkOptions,
  ): Promise<SnapshotPruneSdkResult>;
  /** Reports which of the mailbox's calendar objects are still referenced; see `OutlookApi.findReferencedContent`. */
  findReferencedContent(
    mailbox: string,
    options: ReferencedContentSdkOptions,
  ): Promise<ReferencedContentSdkResult>;
  /**
   * Moves an unreadable snapshot manifest to `_quarantine/{storageKey}` so listings, status and
   * backups stop reporting it. Refuses an object that reads cleanly or does not exist.
   */
  quarantine(storageKey: string): Promise<SdkQuarantineResult>;
  /**
   * Counts each calendar's pending delta items from the stored link, reading at most 5 pages
   * (`pendingCapped` marks a lower bound) and never saving the link it advances to, so the next
   * `backup` still picks up every change. `checkpointExpired` marks a link Graph rejected. Writes
   * no cursor, snapshot or lease. Rejects with `AuthError` or `MailboxNotLicensedError` when Graph
   * refuses the peek.
   */
  checkStatus(mailbox: string): Promise<CalendarSdkStatusResult>;
  /**
   * Reports the mailbox's backup statistics: snapshot count, first and latest backup, a monthly
   * breakdown, and the newest snapshot's totals per calendar. Reads the summary index and the newest
   * manifest only, and makes no Graph request beyond the address lookup. Rejects with
   * `UnreadableObjectsError` when a manifest it needs could not be read, and with `NotFoundError`
   * when the newest manifest is removed while the call reads it.
   */
  getStats(mailbox: string): Promise<CalendarSdkStats>;
}
