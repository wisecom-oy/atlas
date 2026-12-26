import { randomBytes } from 'node:crypto';
import {
  apply_run_retention,
  type RunRetention,
} from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { open_owner_erasure } from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';
import {
  drive_state_since_erasure,
  select_resumable_cursor,
  type ResumableCursor,
} from '@wisecom/atlas-drive/shared/delta-cursor/cursor-snapshot-binding';
import type {
  BackupProgressReporter,
  HeldOwnerLease,
  LatestReadableManifest,
  OneDriveBackupOptions,
  OneDriveConnector,
  OneDriveDeltaCursor,
  OneDriveDeltaCursorRepository,
  OneDriveDrive,
  OneDriveFileVersionIndexRepository,
  OneDriveManifestRepository,
  OneDriveSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import type { DriveTrackingState, VersionStats } from '@/services/backup/delta-item-processor';
import { load_run_version_collector } from '@/services/versioning/run-version-collector';
import {
  build_tracking_state,
  create_run_metadata_capture,
} from '@/services/backup/run-metadata-capture';
import { cleanup_stale_staging } from '@/services/backup/large-file-pipeline';
import { has_folder_scope_changed, normalize_folder_scope } from '@/services/backup/folder-scope';
import { ONEDRIVE_KEYS } from '@/services/shared/storage-keys';

/** The ports a OneDrive backup run reads from and commits through. */
export interface DriveBackupPorts {
  readonly connector: OneDriveConnector;
  readonly manifests: OneDriveManifestRepository;
  readonly file_indexes: OneDriveFileVersionIndexRepository;
  readonly cursors: OneDriveDeltaCursorRepository;
}

/** Where a run starts from: its retention, the manifest head, its folder scope and its cursor. */
export interface DriveBackupResume {
  /** The run's context carrying its Object Lock policy, and that policy as the manifest records it. */
  readonly retention: RunRetention;
  /** The newest readable manifest before this run writes its own; none from before an erasure. */
  readonly head: LatestReadableManifest<OneDriveSnapshotManifest>;
  readonly folder_scope: string | undefined;
  readonly resume: ResumableCursor<OneDriveDeltaCursor>;
}

/** Which owner a run backs up, the caller's options, and the progress reporter the scan updates. */
export interface DriveBackupRequest {
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly options: OneDriveBackupOptions;
  readonly progress: BackupProgressReporter | undefined;
}

/** A run's context, its tracking state as the cursor saves it, and the instant its manifest records. */
export interface OpenedDriveBackup {
  readonly run: DriveBackupRun;
  /** The same object as `run.tracking_state`, typed with every member the cursor saves. */
  readonly tracking: Required<DriveTrackingState>;
  readonly manifest_created_at: Date;
}

/**
 * Applies the run's retention, reads the stored cursor and the manifest head, and decides how much
 * of the cursor the run resumes. Nothing from before an erasure of the owner is built on (#1154).
 */
export async function resolve_backup_resume(
  ports: DriveBackupPorts,
  tenant_ctx: TenantContext,
  lease: HeldOwnerLease,
  owner_id: string,
  options: OneDriveBackupOptions,
): Promise<DriveBackupResume> {
  // Per-object retention carried by this run's context, not the bucket default: concurrent
  // runs on one tenant would overwrite each other's bucket setting (#551).
  const retention = await apply_run_retention(tenant_ctx, options.object_lock_request);
  const ctx = retention.ctx;
  const stored_cursor = await ports.cursors.load(ctx, owner_id);
  // Read before this run saves a manifest, which would become the head and hide a damaged one.
  const latest = await ports.manifests.find_latest_readable(ctx, owner_id);
  const erasure = await open_owner_erasure(ctx.storage, { workload: 'onedrive', owner_id }, lease);
  const since_erasure = drive_state_since_erasure(erasure, latest, stored_cursor);
  const folder_scope = normalize_folder_scope(options.folder_scope);
  // A changed scope or a cursor whose snapshot is gone reads in full, as `--full` does: either
  // would otherwise resume past changes no snapshot holds (issue #725).
  const resume = await select_resumable_cursor(ctx, ONEDRIVE_KEYS, owner_id, stored_cursor, {
    unit: 'drive',
    force_full: options.force_full === true,
    scope_changed: has_folder_scope_changed(stored_cursor, folder_scope),
    erased_reason: since_erasure.erased_reason,
    missing_snapshot_ids: since_erasure.head.missing_snapshot_ids,
  });
  return { retention, head: since_erasure.head, folder_scope, resume };
}

/** Lists the owner's drives, warning when there are none. */
export async function list_scan_targets(
  connector: OneDriveConnector,
  tenant_id: string,
  owner_id: string,
): Promise<OneDriveDrive[]> {
  const drives = await connector.list_drives({ tenant_id, owner_id });
  // An empty list is what Graph answers for an owner whose OneDrive was never provisioned.
  // A revoked grant is a 403, which `list_drives` has already turned into the permission
  // error, so reading empty as a permission fault sent the operator to check a consent grant
  // that was fine (issue #369). Nothing to back up is a clean run with no snapshot.
  if (drives.length === 0) {
    logger.warn(`Owner ${owner_id} has no OneDrive drives; there is nothing to back up`);
  }
  return drives;
}

/**
 * Builds the run's context: the delta links and tracking it resumes, a fresh snapshot id, and the
 * version collector seeded from the cursor's watermarks. Clears stale staging uploads first.
 */
export async function open_backup_run(
  ports: DriveBackupPorts,
  request: DriveBackupRequest,
  start: DriveBackupResume,
): Promise<OpenedDriveBackup> {
  const { tenant_id, owner_id, options, progress } = request;
  const ctx = start.retention.ctx;
  const previous_cursor = start.resume.previous_cursor;
  const delta_link_by_drive: Record<string, string> = {
    ...(previous_cursor?.delta_link_by_drive ?? {}),
  };
  const tracking = build_tracking_state(previous_cursor);

  await cleanup_stale_staging(ctx, owner_id);

  const manifest_created_at = new Date();
  const snapshot_id = `od-snap-${manifest_created_at.getTime()}-${randomBytes(3).toString('hex')}`;
  // Watermarks are read from the cursor even on a forced full run: they
  // record which historical versions Graph already handed over, not where
  // the delta stream stopped, and discarding them would re-download every
  // version of every file (issue #161).
  const versions = await load_run_version_collector(
    ports.file_indexes,
    ctx,
    owner_id,
    start.resume,
  );
  const version_stats = create_version_stats();
  const run: DriveBackupRun = {
    connector: ports.connector,
    tenant_id,
    owner_id,
    snapshot_id,
    ctx,
    tracking_state: tracking,
    delta_link_by_drive,
    previous_cursor,
    force_full: options.force_full === true,
    folder_scope: start.folder_scope,
    versions,
    version_stats,
    on_version_stats_update: (stored, unavailable, failed) => {
      version_stats.total_versions_stored = stored;
      version_stats.total_versions_unavailable = unavailable;
      version_stats.total_versions_failed = failed;
    },
    progress,
    control: options,
    capture: create_run_metadata_capture(
      ports.connector,
      ports.manifests,
      ctx,
      owner_id,
      start.head,
    ),
  };
  return { run, tracking, manifest_created_at };
}

/** The run's version totals, all zero until the scan reports its first file. */
function create_version_stats(): VersionStats {
  return { total_versions_stored: 0, total_versions_unavailable: 0, total_versions_failed: 0 };
}
