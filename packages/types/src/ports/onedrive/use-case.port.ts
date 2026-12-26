import type { ChainReadReport } from '@/ports/shared/chain-read.port';
import type {
  OneDriveFileVersionRecord,
  OneDriveManifestEntry,
  OneDriveSnapshotManifest,
} from '@/domain/onedrive/manifest';
import type { OneDriveSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type { ManifestObjectLockPolicy } from '@/domain/outlook/manifest';
import type {
  BackupProgressReporter,
  NoSnapshotReason,
  ObjectLockRequest,
  RetentionExtensionReport,
} from '@/ports/backup/use-case.port';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { DrivePermissionListing } from '@/ports/drive/permission-listing.port';
import type { VerificationFailure, VerificationOptions } from '@/ports/verification/use-case.port';
import type {
  DriveVersionRestoreOptions,
  DriveVersionRestoreResult,
} from '@/ports/drive/version-restore.port';

export interface OneDriveBackupSummary {
  readonly drives_scanned: number;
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

export interface OneDriveBackupResult {
  readonly owner_id: string;
  readonly snapshot: OneDriveSnapshotManifest | undefined;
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
  readonly summary: OneDriveBackupSummary;
}

export interface OneDriveBackupOptions extends OperationControlOptions {
  readonly force_full?: boolean | undefined;
  readonly owner_email?: string | undefined;
  readonly owner_display_name?: string | undefined;
  /**
   * Restrict the backup to one folder and its descendants, e.g. `/Projects`.
   * Absent backs up the whole drive. Changing the scope between runs forces a
   * full re-crawl, because a delta link is drive-wide and cannot be resumed
   * under a different filter. A scope that matches no folder is reported in
   * `summary.errors`, and the run is unhealthy.
   */
  readonly folder_scope?: string | undefined;
  /**
   * Object Lock retention for this run only, stamped on each backup object the run writes: file
   * content, file versions, the run's version index and its snapshot manifest. It is not a bucket
   * setting. Atlas never sets or changes the bucket's default retention, so the request does not
   * affect other runs, other owners or other workloads, and a later run without it writes no lock.
   *
   * The run writes its delta cursor, snapshot summary index and owner lease, and the staging
   * uploads of files of 64 MiB and larger, without the lock (#919). The bucket must be versioned
   * with Object Lock enabled, or the run fails before it stores any backup data. The result's
   * `object_lock` reports the policy the run applied.
   */
  readonly object_lock_request?: ObjectLockRequest | undefined;
  /**
   * CLI presenter hook: builds a per-drive progress reporter before the scan
   * starts. Drive totals arrive via `set_row_total` once each delta is fetched.
   * When absent the service reports progress nowhere.
   */
  readonly create_progress?:
    ((drives: { name: string; total_items: number }[]) => BackupProgressReporter) | undefined;
}

export interface OneDriveCatalogUseCase {
  /** Lists all OneDrive snapshots for an owner. */
  list_onedrive_snapshots(tenant_id: string, owner_id: string): Promise<OneDriveSnapshotManifest[]>;

  /** Lists an owner's OneDrive snapshots from its summary index, newest first, without entries. */
  list_onedrive_snapshot_summaries(
    tenant_id: string,
    owner_id: string,
  ): Promise<OneDriveSnapshotSummary[]>;

  /**
   * Yields the live items a snapshot holds, `page_size` at a time: the newest entry of each file
   * and folder, merged from the snapshot and every older one of the owner.
   *
   * @throws NotFoundError when the owner has no such snapshot.
   */
  list_onedrive_snapshot_items(
    tenant_id: string,
    owner_id: string,
    snapshot_id: string,
    page_size: number,
  ): AsyncGenerator<OneDriveManifestEntry[]>;

  /** Lists all version records for a specific file. */
  list_onedrive_file_versions(
    tenant_id: string,
    owner_id: string,
    file_ref: string,
  ): Promise<OneDriveFileVersionRecord[]>;

  /**
   * Lists the non-inherited permissions captured for each item at a snapshot, the newest one when
   * `snapshot_id` is absent.
   *
   * @throws NotFoundError when the owner has no snapshot, or not the one named.
   */
  list_onedrive_permissions(
    tenant_id: string,
    owner_id: string,
    snapshot_id?: string,
  ): Promise<DrivePermissionListing>;
}

export interface OneDriveVersionRestoreUseCase {
  /**
   * Restores stored version bytes back into OneDrive.
   *
   * Reads the bytes Atlas holds rather than promoting a version in the
   * service: after a mass encrypt-and-sync the live version history may be
   * trimmed or gone, and only a checksum-verified copy proves the operator
   * gets what the backup recorded.
   */
  restore_onedrive_version(
    tenant_id: string,
    owner_id: string,
    options: DriveVersionRestoreOptions,
  ): Promise<DriveVersionRestoreResult>;
}

export interface OneDriveBackupUseCase {
  /** Executes an incremental (or full) OneDrive backup for a user. */
  backup_onedrive(
    tenant_id: string,
    owner_id: string,
    options?: OneDriveBackupOptions,
  ): Promise<OneDriveBackupResult>;
}

export interface OneDriveVerificationResult extends Pick<ChainReadReport, 'chain_unverified'> {
  readonly snapshot_id: string;
  readonly total_checked: number;
  readonly passed: number;
  readonly failed_file_ids: string[];
  /** The files in `failed_file_ids` with the reason for each. Atlas always sets it. */
  readonly failures?: VerificationFailure[] | undefined;
  readonly index_issues: string[];
  readonly interrupted: boolean;
  /** Damaged manifests outside the snapshot's chain, and damaged version indexes, by key (issue #631). */
  readonly unreadable_keys?: string[] | undefined;
}

export interface OneDriveVerificationUseCase {
  /** Verifies integrity of a OneDrive snapshot. */
  verify_onedrive_snapshot(
    tenant_id: string,
    owner_id: string,
    snapshot_id: string,
    options?: VerificationOptions,
  ): Promise<OneDriveVerificationResult>;
}
