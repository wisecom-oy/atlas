import type { ContactsSnapshotManifest } from '@/domain/contacts/manifest';
import type { ManifestObjectLockPolicy } from '@/domain/outlook/manifest';
import type { ContactsSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type {
  BackupProgressReporter,
  NoSnapshotReason,
  ObjectLockRequest,
  RetentionExtensionReport,
} from '@/ports/backup/use-case.port';
import type { ContactsStoredContact, ContactsStoredPhoto } from '@/ports/contacts/stored-item.port';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { VerificationOptions, VerificationResult } from '@/ports/verification/use-case.port';

export interface ContactsBackupOptions extends OperationControlOptions {
  /** Ignore stored delta links, re-read every folder and write a snapshot even when nothing changed. */
  readonly force_full?: boolean | undefined;
  readonly object_lock_request?: ObjectLockRequest | undefined;
  /** CLI presenter hook; when absent the service reports progress nowhere. */
  readonly create_progress?:
    ((folders: { name: string; total_items: number }[]) => BackupProgressReporter) | undefined;
}

export interface ContactsBackupSummary {
  readonly folders_scanned: number;
  readonly contacts_changed: number;
  readonly contacts_removed: number;
  readonly objects_stored: number;
  readonly snapshot_created: boolean;
  /** Set only when a clean run created no snapshot. */
  readonly no_snapshot_reason?: NoSnapshotReason | undefined;
  readonly errors: string[];
  /** Conditions that did not fail the run, such as a folder the listing left out that still exists. */
  readonly warnings: string[];
  readonly healthy: boolean;
  /**
   * Newer manifests that could not be read, by key. The run then read every folder in full and
   * wrote a fresh snapshot instead of building on them (issue #631).
   */
  readonly unreadable_keys?: string[] | undefined;
}

export interface ContactsBackupResult {
  readonly mailbox_id: string;
  readonly snapshot: ContactsSnapshotManifest | undefined;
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
  readonly summary: ContactsBackupSummary;
}

export interface ContactsRestoreOptions extends OperationControlOptions {
  readonly snapshot_id: string;
  /** Mailbox to restore into. Defaults to the source mailbox. */
  readonly target_mailbox_id?: string | undefined;
  /**
   * Restore only these contacts, by the `contact_id` the snapshot records. Only the contact folders
   * that hold a selected contact, and their parent folders, are mapped or created. Omitted, the
   * whole snapshot is restored. An empty list, or a list none of whose IDs the snapshot holds,
   * rejects with NotFoundError before any Graph request.
   */
  readonly contact_ids?: readonly string[] | undefined;
}

export interface ContactsRestoreResult {
  readonly snapshot_id: string;
  readonly contacts_restored: number;
  /** Contacts left alone because the target folder already holds a matching contact. */
  readonly contacts_skipped: number;
  readonly folders_created: number;
  readonly errors: string[];
  readonly interrupted: boolean;
  /**
   * `contact_ids` values the snapshot does not hold while other values matched. The run is
   * partial, and the CLI exits 2. Absent when every value matched or no `contact_ids` were given.
   */
  readonly unmatched_contact_ids?: string[] | undefined;
}

export interface ContactsBackupUseCase {
  /** Backs up one mailbox's personal contacts incrementally. */
  backup_contacts(
    tenant_id: string,
    mailbox_id: string,
    options?: ContactsBackupOptions,
  ): Promise<ContactsBackupResult>;
}

export interface ContactsRestoreUseCase {
  /** Restores a contacts snapshot into the source or a target mailbox without overwriting existing contacts. */
  restore_contacts(
    tenant_id: string,
    mailbox_id: string,
    options: ContactsRestoreOptions,
  ): Promise<ContactsRestoreResult>;
}

export interface ContactsCatalogUseCase {
  /** Lists a mailbox's contacts snapshots, newest first. */
  list_contacts_snapshots(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsSnapshotManifest[]>;

  /** Lists a mailbox's contacts snapshots from its summary index, newest first (#727). */
  list_contacts_snapshot_summaries(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsSnapshotSummary[]>;

  /**
   * Reads one snapshot's manifest, and no other. Reads storage only.
   *
   * @throws NotFoundError when the mailbox has no snapshot with this ID.
   * @throws UnreadableObjectsError naming the key when the manifest is damaged.
   */
  get_contacts_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<ContactsSnapshotManifest>;

  /**
   * Reads one stored contact of a snapshot. Reads storage only.
   *
   * @throws NotFoundError when the snapshot or the contact in it does not exist.
   * @throws UnreadableObjectsError naming the key when the stored contact is damaged.
   */
  read_contact(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    contact_id: string,
  ): Promise<ContactsStoredContact>;

  /**
   * Reads the stored photo of one contact. Reads storage only.
   *
   * @throws NotFoundError when the snapshot, the contact, or a photo for it does not exist.
   * @throws UnreadableObjectsError naming the key when the stored photo is damaged.
   */
  read_contact_photo(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    contact_id: string,
  ): Promise<ContactsStoredPhoto>;
}

export interface ContactsVerificationUseCase {
  /** Verifies every object a contacts snapshot references. */
  verify_contacts_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    options?: VerificationOptions,
  ): Promise<VerificationResult>;
}

export interface ContactsDeletionUseCase {
  /** Deletes all backed-up contacts data for a mailbox. */
  delete_mailbox_data(tenant_id: string, mailbox_id: string): Promise<DeletionResult>;

  /** Deletes one contacts snapshot manifest. Shared content objects are kept. */
  delete_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<DeletionResult>;
}
