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
  HeldOwnerLease,
  LatestReadableManifest,
  SharePointBackupOptions,
  SharePointDeltaCursor,
  SharePointDeltaCursorRepository,
  SharePointDocumentLibrary,
  SharePointFileVersionIndexRepository,
  SharePointManifestRepository,
  SharePointSiteConnector,
  SharePointSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';
import { build_tracking_state } from '@/services/backup/file-tracking-state';
import { create_run_metadata_capture } from '@/services/backup/run-metadata-capture';
import { cleanup_stale_staging } from '@/services/backup/large-file-pipeline';
import { load_run_version_collector } from '@/services/versioning/run-version-collector';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

/** The ports a SharePoint site backup reads from and commits through. */
export interface SiteBackupPorts {
  readonly connector: SharePointSiteConnector;
  readonly manifests: SharePointManifestRepository;
  readonly file_indexes: SharePointFileVersionIndexRepository;
  readonly cursors: SharePointDeltaCursorRepository;
}

/** Where a run starts from: its retention, the manifest head and its cursor. */
export interface SiteBackupResume {
  /** The run's context carrying its Object Lock policy, and that policy as the manifest records it. */
  readonly retention: RunRetention;
  /** The newest readable manifest before this run writes its own; none from before an erasure. */
  readonly head: LatestReadableManifest<SharePointSnapshotManifest>;
  readonly resume: ResumableCursor<SharePointDeltaCursor>;
}

/** Which site a run backs up, and the caller's options. */
export interface SiteBackupRequest {
  readonly tenant_id: string;
  readonly site_id: string;
  readonly options: SharePointBackupOptions;
}

/** A run's context and the instant its manifest records. */
export interface OpenedSiteBackup {
  readonly run: SiteBackupRun;
  readonly manifest_created_at: Date;
}

/**
 * Applies the run's retention, reads the stored cursor and the manifest head, and decides how much
 * of the cursor the run resumes. Nothing from before an erasure of the site is built on (#1154).
 */
export async function resolve_backup_resume(
  ports: SiteBackupPorts,
  tenant_ctx: TenantContext,
  lease: HeldOwnerLease,
  site_id: string,
  options: SharePointBackupOptions,
): Promise<SiteBackupResume> {
  // Per-object retention carried by this run's context, not the bucket default: concurrent
  // runs on one tenant would overwrite each other's bucket setting (#551).
  const retention = await apply_run_retention(tenant_ctx, options.object_lock_request);
  const ctx = retention.ctx;
  const stored_cursor = await ports.cursors.load(ctx, site_id);
  // Read before this run saves a manifest, which would become the head and hide a damaged one.
  const latest = await ports.manifests.find_latest_readable(ctx, site_id);
  const erasure = await open_owner_erasure(
    ctx.storage,
    { workload: 'sharepoint', owner_id: site_id },
    lease,
  );
  const since_erasure = drive_state_since_erasure(erasure, latest, stored_cursor);
  // A cursor whose snapshot is gone reads in full, as `--full` does: it would otherwise resume
  // past changes no snapshot holds (issue #725).
  const resume = await select_resumable_cursor(ctx, SHAREPOINT_KEYS, site_id, stored_cursor, {
    unit: 'library',
    force_full: options.force_full === true,
    erased_reason: since_erasure.erased_reason,
    missing_snapshot_ids: since_erasure.head.missing_snapshot_ids,
  });
  return { retention, head: since_erasure.head, resume };
}

/** Lists the site's document libraries, warning when there are none. */
export async function list_scan_targets(
  connector: SharePointSiteConnector,
  tenant_id: string,
  site_id: string,
): Promise<SharePointDocumentLibrary[]> {
  const libraries = await connector.list_document_libraries({ tenant_id, owner_id: site_id });
  // Same reasoning as the OneDrive twin: a revoked grant is a 403 that
  // `list_document_libraries` has already named, so an empty list is a site with no document
  // library rather than a permission fault (issue #369).
  if (libraries.length === 0) {
    logger.warn(`Site ${site_id} has no document libraries; there is nothing to back up`);
  }
  return libraries;
}

/**
 * Builds the run's context: the delta links and tracking it resumes, a fresh snapshot id, and the
 * version collector seeded from the cursor's watermarks. Clears stale staging uploads first.
 */
export async function open_backup_run(
  ports: SiteBackupPorts,
  request: SiteBackupRequest,
  start: SiteBackupResume,
): Promise<OpenedSiteBackup> {
  const { tenant_id, site_id, options } = request;
  const ctx = start.retention.ctx;
  const previous_cursor = start.resume.previous_cursor;
  const delta_link_by_drive: Record<string, string> = {
    ...(previous_cursor?.delta_link_by_drive ?? {}),
  };
  const tracking = build_tracking_state(previous_cursor);

  await cleanup_stale_staging(ctx, site_id);

  const manifest_created_at = new Date();
  const snapshot_id = `sp-snap-${manifest_created_at.getTime()}-${randomBytes(3).toString('hex')}`;
  // Watermarks are read from the cursor even on a forced full run: they
  // record which historical versions Graph already handed over, not where
  // the delta stream stopped, and discarding them would re-download every
  // version of every file (issue #161).
  const versions = await load_run_version_collector(ports.file_indexes, ctx, site_id, start.resume);
  const run: SiteBackupRun = {
    connector: ports.connector,
    tenant_id,
    site_id,
    snapshot_id,
    ctx,
    options,
    tracking,
    previous_cursor,
    delta_link_by_drive,
    versions,
    version_stats: {
      total_versions_stored: 0,
      total_versions_unavailable: 0,
      total_versions_failed: 0,
    },
    capture: create_run_metadata_capture(
      ports.connector,
      ports.manifests,
      ctx,
      site_id,
      start.head,
    ),
  };
  return { run, manifest_created_at };
}
