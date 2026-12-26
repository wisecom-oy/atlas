import type { ChainReadReport } from '@/ports/shared/chain-read.port';
import type { DrivePermissionListing } from '@/ports/drive/permission-listing.port';
import type {
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointSnapshotManifest,
} from '@/domain/sharepoint/manifest';
import type { SharePointSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type { ManifestObjectLockPolicy } from '@/domain/outlook/manifest';
import type {
  NoSnapshotReason,
  ObjectLockRequest,
  RetentionExtensionReport,
} from '@/ports/backup/use-case.port';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { VerificationFailure, VerificationOptions } from '@/ports/verification/use-case.port';
import type {
  DriveVersionRestoreOptions,
  DriveVersionRestoreResult,
} from '@/ports/drive/version-restore.port';

export interface SharePointBackupSummary {
  readonly libraries_scanned: number;
  readonly files_changed: number;
  readonly files_stored: number;
  readonly files_deduplicated: number;
  readonly deleted_items: number;
  readonly cursor_updated: boolean;
  readonly snapshot_created: boolean;
  /**
   * Set only when a cleanly completed run created no snapshot, saying which reason it was.
   * Absent when a snapshot was created, and on an interrupted or unhealthy run, where `errors`
   * and `healthy` say what happened instead.
   */
  readonly no_snapshot_reason?: NoSnapshotReason | undefined;
  readonly versions_stored: number;
  readonly versions_unavailable: number;
  readonly errors: string[];
  readonly warnings: string[];
  readonly healthy: boolean;
  /**
   * Earlier manifests a re-crawl could not read while placing tombstones, by key. The run still
   * completed; only those manifests' files went uncompared (issue #631).
   */
  readonly unreadable_keys?: string[] | undefined;
}

export interface SharePointBackupResult {
  readonly site_id: string;
  readonly snapshot: SharePointSnapshotManifest | undefined;
  /**
   * The Object Lock retention the run stamped on the backup objects it wrote: the mode and days it
   * requested, and the mode and retain-until instant it applied. Set whenever the run requested
   * retention, also when it created no snapshot; `snapshot.object_lock` holds the same when it did.
   * Absent when the run requested none, and when it was cancelled before its scan started (#975).
   */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  /** What the run did to reused objects; present when it asked for `extend_retention`. */
  readonly retention_extension?: RetentionExtensionReport | undefined;
  readonly interrupted: boolean;
  readonly summary: SharePointBackupSummary;
}

export interface SharePointBackupOptions extends OperationControlOptions {
  readonly force_full?: boolean | undefined;
  readonly site_url?: string | undefined;
  readonly site_display_name?: string | undefined;
  /**
   * Object Lock retention for this run only, stamped on each backup object the run writes: file
   * content, file versions, the run's version index and its snapshot manifest. It is not a bucket
   * setting. Atlas never sets or changes the bucket's default retention, so the request does not
   * affect other runs, other sites or other workloads, and a later run without it writes no lock.
   *
   * The run writes its delta cursor, snapshot summary index and owner lease, and the staging
   * uploads of files of 64 MiB and larger, without the lock (#919). The bucket must be versioned
   * with Object Lock enabled, or the run fails before it stores any backup data. The result's
   * `object_lock` reports the policy the run applied.
   */
  readonly object_lock_request?: ObjectLockRequest | undefined;
  /**
   * Back up the site's subsites as well. Each subsite is a Graph site in its
   * own right and gets its own snapshot, so this is a fan-out over the normal
   * per-site pipeline. When false, uncovered subsites are reported as warnings.
   */
  readonly include_subsites?: boolean | undefined;
}

export interface SharePointBackupUseCase {
  /** Executes an incremental (or full) SharePoint backup for a site. */
  backup_site(
    tenant_id: string,
    site_id: string,
    options?: SharePointBackupOptions,
  ): Promise<SharePointBackupResult>;
}

export interface SharePointSiteTreeBackupUseCase {
  /**
   * Backs up a site and, when `include_subsites` is set, every subsite beneath
   * it. Returns one result per backed-up site, root first.
   */
  backup_site_tree(
    tenant_id: string,
    root_site_id: string,
    options?: SharePointBackupOptions,
  ): Promise<SharePointBackupResult[]>;
}

export interface SharePointVerificationResult extends Pick<ChainReadReport, 'chain_unverified'> {
  readonly snapshot_id: string;
  readonly total_checked: number;
  readonly passed: number;
  readonly failed_file_ids: string[];
  /** The files in `failed_file_ids` with the reason for each. Atlas always sets it. */
  readonly failures?: VerificationFailure[] | undefined;
  readonly interrupted: boolean;
  readonly index_issues: string[];
  /** Damaged manifests outside the snapshot's chain, and damaged version indexes, by key (issue #631). */
  readonly unreadable_keys?: string[] | undefined;
}

export interface SharePointVerificationUseCase {
  /** Verifies integrity of a SharePoint snapshot. */
  verify_sharepoint_snapshot(
    tenant_id: string,
    site_id: string,
    snapshot_id: string,
    options?: VerificationOptions,
  ): Promise<SharePointVerificationResult>;
}

export interface SharePointCatalogUseCase {
  /** Lists all SharePoint snapshots for a site. */
  list_sharepoint_snapshots(
    tenant_id: string,
    site_id: string,
  ): Promise<SharePointSnapshotManifest[]>;

  /** Lists a site's SharePoint snapshots from its summary index, newest first, without entries. */
  list_sharepoint_snapshot_summaries(
    tenant_id: string,
    site_id: string,
  ): Promise<SharePointSnapshotSummary[]>;

  /**
   * Yields the live items a snapshot holds, `page_size` at a time: the newest entry of each file
   * and folder, merged from the snapshot and every older one of the site.
   *
   * @throws NotFoundError when the site has no such snapshot.
   */
  list_sharepoint_snapshot_items(
    tenant_id: string,
    site_id: string,
    snapshot_id: string,
    page_size: number,
  ): AsyncGenerator<SharePointManifestEntry[]>;

  /** Lists all version records for a specific file. */
  list_sharepoint_file_versions(
    tenant_id: string,
    site_id: string,
    file_ref: string,
  ): Promise<SharePointFileVersionRecord[]>;

  /**
   * Lists the non-inherited permissions captured for each item at a snapshot, the newest one when
   * `snapshot_id` is absent.
   *
   * @throws NotFoundError when the site has no snapshot, or not the one named.
   */
  list_sharepoint_permissions(
    tenant_id: string,
    site_id: string,
    snapshot_id?: string,
  ): Promise<DrivePermissionListing>;
}

export interface SharePointVersionRestoreUseCase {
  /**
   * Restores stored version bytes back into a SharePoint library.
   *
   * Reads the bytes Atlas holds rather than promoting a version in the
   * service: after a mass encrypt-and-sync the live version history may be
   * trimmed or gone, and only a checksum-verified copy proves the operator
   * gets what the backup recorded.
   */
  restore_sharepoint_version(
    tenant_id: string,
    site_id: string,
    options: DriveVersionRestoreOptions,
  ): Promise<DriveVersionRestoreResult>;
}
