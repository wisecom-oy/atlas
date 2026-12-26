import type { SyncOptions, SyncResult } from '@/ports/backup/use-case.port';
import type { VerificationOptions, VerificationResult } from '@/ports/verification/use-case.port';
import type { RestoreOptions, RestoreResult } from '@/ports/restore/use-case.port';
import type { SaveOptions, SaveResult } from '@/ports/save/use-case.port';
import type {
  MailboxSummary,
  OutlookSnapshotListing,
  ReadMessageResult,
} from '@/ports/catalog/use-case.port';
import type { SnapshotItemPageOptions } from '@/ports/catalog/snapshot-item-page.port';
import type { Manifest, ManifestEntry } from '@/domain/outlook/manifest';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type {
  ReferencedContentSdkOptions,
  ReferencedContentSdkResult,
  SnapshotPruneSdkOptions,
  SnapshotPruneSdkResult,
} from '@/ports/retention/api.port';
import type { MailboxStats } from '@/domain/stats/stats';
import type { MailboxStatusResult } from '@/ports/status/use-case.port';
import type { TenantMailbox, MailboxDiscoveryOptions } from '@/ports/outlook/discovery.port';
import type { SdkOperationOptions } from '@/ports/atlas/progress-event.port';
import type { TargetTenantOption } from '@/ports/atlas/tenant.port';
import type { Camelize } from '@/public/case-convert';
import type { SdkQuarantineResult } from '@/ports/storage/quarantine.port';

/**
 * The public Outlook surface. Every option and result is the camelCase view of the internal
 * snake_case model, converted at the SDK boundary (issue #45), and named here so that editor
 * completion and `docs/reference/sdk.md` show a type rather than a mapped-type expression.
 */
export type OutlookBackupOptions = Camelize<
  Omit<
    SyncOptions,
    'progress' | 'create_progress' | 'on_progress' | 'should_interrupt' | 'should_force_stop'
  >
> &
  SdkOperationOptions & {
    /**
     * Escalation beyond `signal`. Aborting `signal` finishes the page in flight, persists the
     * delta link for completed folders, and returns a resumable snapshot. Aborting
     * `hardStopSignal` drops the page in flight and its pending attachments, so the affected
     * folder keeps its previous delta link and is re-enumerated on the next run. Both return a
     * result with `interrupted: true`; neither throws.
     */
    readonly hardStopSignal?: AbortSignal;
  };
export type OutlookVerificationOptions = Camelize<
  Omit<VerificationOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type OutlookRestoreOptions = Camelize<
  Omit<RestoreOptions, 'create_progress' | 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions &
  TargetTenantOption;
export type OutlookSaveOptions = Camelize<
  Omit<SaveOptions, 'create_progress' | 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;

export type OutlookBackupResult = Camelize<SyncResult>;
export type OutlookVerificationResult = Camelize<VerificationResult>;
export type OutlookRestoreResult = Camelize<RestoreResult>;
export type OutlookSaveResult = Camelize<SaveResult>;
export type OutlookMailboxSummary = Camelize<MailboxSummary>;
export type OutlookSnapshotManifest = Camelize<Manifest>;
export type OutlookSnapshotItem = Camelize<ManifestEntry>;
export type OutlookSdkSnapshotSummary = Camelize<OutlookSnapshotListing>;
export type OutlookReadMessageResult = Camelize<ReadMessageResult>;
export type OutlookDeletionResult = Camelize<DeletionResult>;
export type OutlookMailboxStats = Camelize<MailboxStats>;
export type OutlookMailboxStatus = Camelize<MailboxStatusResult>;
export type OutlookTenantMailbox = Camelize<TenantMailbox>;
export type OutlookMailboxDiscoveryOptions = Camelize<MailboxDiscoveryOptions>;

/** Mailbox arguments take an Entra object ID or a mail address; an address is resolved to its object ID first. */
export interface OutlookApi {
  backup(mailboxId: string, options?: OutlookBackupOptions): Promise<OutlookBackupResult>;
  verify(
    snapshotId: string,
    options?: OutlookVerificationOptions,
  ): Promise<OutlookVerificationResult>;
  restore(snapshotId: string, options?: OutlookRestoreOptions): Promise<OutlookRestoreResult>;
  restoreMailbox(mailboxId: string, options?: OutlookRestoreOptions): Promise<OutlookRestoreResult>;
  save(snapshotId: string, options?: OutlookSaveOptions): Promise<OutlookSaveResult>;
  saveMailbox(mailboxId: string, options?: OutlookSaveOptions): Promise<OutlookSaveResult>;
  listMailboxes(): Promise<OutlookMailboxSummary[]>;
  listSnapshots(mailboxId: string): Promise<OutlookSnapshotManifest[]>;
  /** Snapshots from the mailbox's summary index, newest first, without decrypting each manifest. */
  listSnapshotSummaries(mailboxId: string): Promise<OutlookSdkSnapshotSummary[]>;
  /**
   * The messages a snapshot holds, in pages: the newest entry of each, merged from the snapshot and
   * every older one, as `restore` and `save` select them.
   *
   * The chain is read before the first page, one manifest at a time, and items already handed out
   * are released, so it needs memory for the current messages only (issue #1169). `listSnapshots`
   * holds every entry of every snapshot. Nothing is read until the result is iterated.
   */
  listSnapshotItems(
    snapshotId: string,
    options?: SnapshotItemPageOptions,
  ): AsyncIterable<OutlookSnapshotItem[]>;
  getSnapshotDetail(snapshotId: string): Promise<OutlookSnapshotManifest | undefined>;
  readMessage(
    snapshotId: string,
    messageRef: string,
  ): Promise<OutlookReadMessageResult | undefined>;
  deleteMailboxData(mailboxId: string): Promise<OutlookDeletionResult>;
  deleteSnapshot(snapshotId: string): Promise<OutlookDeletionResult>;
  /**
   * Removes the mailbox's snapshots older than `options.before` and keeps every newer one
   * restorable: the oldest kept snapshot absorbs what the older ones recorded, then the older
   * manifests and the content no remaining snapshot references are deleted (issue #977).
   */
  pruneSnapshots(
    mailboxId: string,
    options: SnapshotPruneSdkOptions,
  ): Promise<SnapshotPruneSdkResult>;
  /**
   * Reports which of the owner's content objects its stored manifests still reference, for a
   * consumer that prunes a copy of the bucket itself (issue #1150). The references are the ones
   * `pruneSnapshots` keeps content for. A key may be reported as referenced when nothing needs it;
   * a referenced key is never reported as unreferenced.
   *
   * Reads storage only: no lease, no write, no Graph request. `mailboxId` is the owner segment of
   * the storage keys, the Entra object ID, and is never looked up. Rejects with a `TypeError` when
   * a candidate is not a content key of that owner.
   */
  findReferencedContent(
    mailboxId: string,
    options: ReferencedContentSdkOptions,
  ): Promise<ReferencedContentSdkResult>;
  purgeTenantData(): Promise<OutlookDeletionResult>;
  getMailboxStats(mailboxId: string): Promise<OutlookMailboxStats>;
  checkMailboxStatus(mailboxId: string): Promise<OutlookMailboxStatus>;
  listAvailableMailboxes(options?: OutlookMailboxDiscoveryOptions): Promise<OutlookTenantMailbox[]>;
  /**
   * Moves an unreadable snapshot manifest to `_quarantine/{storageKey}` so listings, status and
   * backups stop reporting it. Refuses an object that reads cleanly or does not exist.
   */
  quarantine(storageKey: string): Promise<SdkQuarantineResult>;
}
