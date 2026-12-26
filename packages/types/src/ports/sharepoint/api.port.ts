import type { DrivePermissionListing } from '@/ports/drive/permission-listing.port';
import type {
  DriveVersionRestoreOptions,
  DriveVersionRestoreResult,
} from '@/ports/drive/version-restore.port';
import type {
  SharePointBackupOptions,
  SharePointBackupResult,
  SharePointVerificationResult,
} from '@/ports/sharepoint/use-case.port';
import type {
  SharePointRestoreOptions,
  SharePointRestoreResult,
} from '@/ports/sharepoint/restore.port';
import type {
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointSnapshotManifest,
} from '@/domain/sharepoint/manifest';
import type { SharePointSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type { SnapshotItemPageOptions } from '@/ports/catalog/snapshot-item-page.port';
import type { FileSaveOptions, FileSaveResult } from '@/ports/save/file-save.port';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type {
  ReferencedContentSdkOptions,
  ReferencedContentSdkResult,
  SnapshotPruneSdkOptions,
  SnapshotPruneSdkResult,
} from '@/ports/retention/api.port';
import type { SharePointSite } from '@/ports/sharepoint/connector.port';
import type { SharePointStatusResult } from '@/ports/sharepoint/status.port';
import type { DriveStats } from '@/domain/stats/stats';
import type { VerificationOptions } from '@/ports/verification/use-case.port';
import type { SdkOperationOptions } from '@/ports/atlas/progress-event.port';
import type { TargetTenantOption } from '@/ports/atlas/tenant.port';
import type { Camelize } from '@/public/case-convert';
import type { SdkQuarantineResult } from '@/ports/storage/quarantine.port';

export type SharePointSdkBackupOptions = Camelize<
  Omit<SharePointBackupOptions, 'create_progress' | 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type SharePointSdkVerificationOptions = Camelize<
  Omit<VerificationOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type SharePointSdkRestoreOptions = Camelize<
  Omit<SharePointRestoreOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions &
  TargetTenantOption;
export type SharePointSdkVersionRestoreOptions = Camelize<
  Omit<DriveVersionRestoreOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type SharePointSdkSaveOptions = Camelize<
  Omit<FileSaveOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;

export type SharePointSdkBackupResult = Camelize<SharePointBackupResult>;
export type SharePointSdkVerificationResult = Camelize<SharePointVerificationResult>;
export type SharePointSdkRestoreResult = Camelize<SharePointRestoreResult>;
export type SharePointSdkVersionRestoreResult = Camelize<DriveVersionRestoreResult>;
export type SharePointSdkSaveResult = Camelize<FileSaveResult>;
export type SharePointSdkSnapshotManifest = Camelize<SharePointSnapshotManifest>;
export type SharePointSdkSnapshotItem = Camelize<SharePointManifestEntry>;
export type SharePointSdkSnapshotSummary = Camelize<SharePointSnapshotSummary>;
export type SharePointSdkPermissionListing = Camelize<DrivePermissionListing>;
export type SharePointSdkFileVersion = Camelize<SharePointFileVersionRecord>;
export type SharePointSdkDeletionResult = Camelize<DeletionResult>;
export type SharePointSdkStatusResult = Camelize<SharePointStatusResult>;
export type SharePointSdkSite = Camelize<SharePointSite>;
export type SharePointSdkStats = Camelize<DriveStats>;

export interface SharePointApi {
  /**
   * Backs up the site and, when `includeSubsites` is set, every subsite beneath it.
   * Returns one result per backed-up site, root first, so a partially covered tree is
   * visible to the caller. With `includeSubsites` unset, the single root result still
   * carries warnings naming the subsites that were not covered.
   */
  backup(
    siteId: string,
    options?: SharePointSdkBackupOptions,
  ): Promise<SharePointSdkBackupResult[]>;
  verify(
    siteId: string,
    snapshotId: string,
    options?: SharePointSdkVerificationOptions,
  ): Promise<SharePointSdkVerificationResult>;
  restore(
    siteId: string,
    options: SharePointSdkRestoreOptions,
  ): Promise<SharePointSdkRestoreResult>;
  /** Restores stored file version bytes back into a SharePoint library. */
  restoreVersion(
    siteId: string,
    options: SharePointSdkVersionRestoreOptions,
  ): Promise<SharePointSdkVersionRestoreResult>;
  save(siteId: string, options: SharePointSdkSaveOptions): Promise<SharePointSdkSaveResult>;
  listSnapshots(siteId: string): Promise<SharePointSdkSnapshotManifest[]>;
  /** Snapshots from the site's summary index, newest first, without decrypting each manifest. */
  listSnapshotSummaries(siteId: string): Promise<SharePointSdkSnapshotSummary[]>;
  /**
   * The live files and folders a snapshot holds, in pages: the newest entry of each, merged from
   * the snapshot and every older one. Needs far less memory than `listSnapshots`; see
   * `OutlookApi.listSnapshotItems`.
   */
  listSnapshotItems(
    siteId: string,
    snapshotId: string,
    options?: SnapshotItemPageOptions,
  ): AsyncIterable<SharePointSdkSnapshotItem[]>;
  listFileVersions(siteId: string, fileRef: string): Promise<SharePointSdkFileVersion[]>;
  /** Captured non-inherited permissions per item at a snapshot, the newest when snapshotId is absent. */
  listPermissions(siteId: string, snapshotId?: string): Promise<SharePointSdkPermissionListing>;
  listSites(): Promise<SharePointSdkSite[]>;
  resolveSite(urlOrId: string): Promise<SharePointSdkSite>;
  deleteSiteData(siteId: string): Promise<SharePointSdkDeletionResult>;
  deleteSnapshot(siteId: string, snapshotId: string): Promise<SharePointSdkDeletionResult>;
  /** Removes the site's snapshots older than `options.before`; see `OutlookApi.pruneSnapshots`. */
  pruneSnapshots(siteId: string, options: SnapshotPruneSdkOptions): Promise<SnapshotPruneSdkResult>;
  /** Reports which of the site's content objects are still referenced; see `OutlookApi.findReferencedContent`. */
  findReferencedContent(
    siteId: string,
    options: ReferencedContentSdkOptions,
  ): Promise<ReferencedContentSdkResult>;
  checkStatus(siteId: string): Promise<SharePointSdkStatusResult>;
  /** Aggregates SharePoint backup statistics; without siteId, tenant-wide across sites. */
  getStats(siteId?: string): Promise<SharePointSdkStats>;
  /**
   * Moves an unreadable manifest or version index to `_quarantine/{storageKey}` so listings, status
   * and backups stop reporting it. Refuses an object that reads cleanly or does not exist.
   */
  quarantine(storageKey: string): Promise<SdkQuarantineResult>;
}
