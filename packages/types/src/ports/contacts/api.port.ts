import type { ContactsSnapshotManifest } from '@/domain/contacts/manifest';
import type { ContactsSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type {
  ContactsBackupOptions,
  ContactsBackupResult,
  ContactsRestoreOptions,
  ContactsRestoreResult,
} from '@/ports/contacts/use-case.port';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type { VerificationOptions, VerificationResult } from '@/ports/verification/use-case.port';
import type { SdkOperationOptions } from '@/ports/atlas/progress-event.port';
import type { TargetTenantOption } from '@/ports/atlas/tenant.port';
import type { ContactsStoredContact, ContactsStoredPhoto } from '@/ports/contacts/stored-item.port';
import type { ContactsSaveOptions, ContactsSaveResult } from '@/ports/contacts/save.port';
import type { ContactsStatusResult } from '@/ports/contacts/status.port';
import type { ContactsMailboxStats } from '@/domain/stats/full-snapshot-stats';
import type {
  ReferencedContentSdkOptions,
  ReferencedContentSdkResult,
  SnapshotPruneSdkOptions,
  SnapshotPruneSdkResult,
} from '@/ports/retention/api.port';
import type { Camelize } from '@/public/case-convert';
import type { SdkQuarantineResult } from '@/ports/storage/quarantine.port';

export type ContactsSdkBackupOptions = Camelize<
  Omit<ContactsBackupOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type ContactsSdkRestoreOptions = Camelize<
  Omit<ContactsRestoreOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions &
  TargetTenantOption;
export type ContactsSdkVerificationOptions = Camelize<
  Omit<VerificationOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;

export type ContactsSdkBackupResult = Camelize<ContactsBackupResult>;
export type ContactsSdkRestoreResult = Camelize<ContactsRestoreResult>;
export type ContactsSdkVerificationResult = Camelize<VerificationResult>;
export type ContactsSdkSnapshotManifest = Camelize<ContactsSnapshotManifest>;
export type ContactsSdkSnapshotSummary = Camelize<ContactsSnapshotSummary>;
export type ContactsSdkDeletionResult = Camelize<DeletionResult>;
export type ContactsSdkStoredContact = Camelize<ContactsStoredContact>;
export type ContactsSdkStoredPhoto = Camelize<ContactsStoredPhoto>;
export type ContactsSdkSaveOptions = Camelize<
  Omit<ContactsSaveOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type ContactsSdkSaveResult = Camelize<ContactsSaveResult>;
export type ContactsSdkStatusResult = Camelize<ContactsStatusResult>;
export type ContactsSdkStats = Camelize<ContactsMailboxStats>;

/** Mailbox arguments accept an Entra object ID or a mail address. */
export interface ContactsApi {
  backup(mailbox: string, options?: ContactsSdkBackupOptions): Promise<ContactsSdkBackupResult>;
  restore(mailbox: string, options: ContactsSdkRestoreOptions): Promise<ContactsSdkRestoreResult>;
  verify(
    mailbox: string,
    snapshotId: string,
    options?: ContactsSdkVerificationOptions,
  ): Promise<ContactsSdkVerificationResult>;
  listSnapshots(mailbox: string): Promise<ContactsSdkSnapshotManifest[]>;
  /**
   * Returns one snapshot's manifest, the same object `listSnapshots` returns for that ID, reading
   * only that manifest. Reads storage only and makes no Graph request. Rejects with `NotFoundError`
   * for an ID the mailbox has no snapshot for and `UnreadableObjectsError` for a damaged manifest.
   */
  getSnapshot(mailbox: string, snapshotId: string): Promise<ContactsSdkSnapshotManifest>;
  /** Lists a mailbox's snapshots from its summary index, without entries (#727). */
  listSnapshotSummaries(mailbox: string): Promise<ContactsSdkSnapshotSummary[]>;
  deleteMailboxData(mailbox: string): Promise<ContactsSdkDeletionResult>;
  deleteSnapshot(mailbox: string, snapshotId: string): Promise<ContactsSdkDeletionResult>;
  /**
   * Reads one stored contact of a snapshot, for an ID `listSnapshots` returned. Reads storage only
   * and makes no Graph request. Rejects with `NotFoundError` for a contact the snapshot does not
   * hold and `UnreadableObjectsError` for a damaged one.
   */
  readContact(
    mailbox: string,
    snapshotId: string,
    contactId: string,
  ): Promise<ContactsSdkStoredContact>;
  /** Reads a stored contact's photo. Rejects with `NotFoundError` when it has none. */
  readContactPhoto(
    mailbox: string,
    snapshotId: string,
    contactId: string,
  ): Promise<ContactsSdkStoredPhoto>;
  /**
   * Exports one snapshot as a zip: one vCard per contact with its photo, the stored JSON, and `contacts.json`.
   * Reads storage only and makes no Graph request.
   */
  save(mailbox: string, options: ContactsSdkSaveOptions): Promise<ContactsSdkSaveResult>;
  /**
   * Removes the mailbox's snapshots created before `options.before` and the content no kept snapshot
   * references. The newest snapshot is always kept, and each kept one stays complete, so no
   * baseline is written and the next backup stays incremental. See `OutlookApi.pruneSnapshots`.
   */
  pruneSnapshots(
    mailbox: string,
    options: SnapshotPruneSdkOptions,
  ): Promise<SnapshotPruneSdkResult>;
  /** Reports which of the mailbox's contact objects are still referenced; see `OutlookApi.findReferencedContent`. */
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
   * Counts each contact folder's pending delta items from the stored link, reading at most 5 pages
   * (`pendingCapped` marks a lower bound) and never saving the link it advances to, so the next
   * `backup` still picks up every change. `checkpointExpired` marks a link Graph rejected. Writes
   * no cursor, snapshot or lease. Rejects with `AuthError` or `MailboxNotLicensedError` when Graph
   * refuses the peek.
   */
  checkStatus(mailbox: string): Promise<ContactsSdkStatusResult>;
  /**
   * Reports the mailbox's backup statistics: snapshot count, first and latest backup, a monthly
   * breakdown, and the newest snapshot's totals per folder. Reads the summary index and the newest
   * manifest only, and makes no Graph request beyond the address lookup. Rejects with
   * `UnreadableObjectsError` when a manifest it needs could not be read, and with `NotFoundError`
   * when the newest manifest is removed while the call reads it.
   */
  getStats(mailbox: string): Promise<ContactsSdkStats>;
}
