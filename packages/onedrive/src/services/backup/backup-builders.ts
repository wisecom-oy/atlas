// Not shared with the SharePoint copy yet (#306, re-measured in #1041). Most of the difference is
// drift rather than provider identity: the cursor tracking type differs (besides OneDrive's
// `folder_scope`), SharePoint alone has `build_package_warnings`, and the result figures name the
// scanned unit (`drives_scanned` or `libraries_scanned`). `build_snapshot_manifest` differs only
// in `owner_email` or `site_url`. `persist_snapshot_backup` is identical but writes through this
// provider's repository ports. #1070 tracks aligning the rest so the common part can move to drive.
import type {
  HeldOwnerLease,
  ManifestObjectLockPolicy,
  NoSnapshotReason,
  OneDriveBackupResult,
  OneDriveChangeType,
  OneDriveDeltaCursor,
  OneDriveDeltaCursorRepository,
  OneDriveDeltaItem,
  OneDriveFileVersionIndex,
  OneDriveFileVersionRecord,
  OneDriveFileVersionIndexRepository,
  OneDriveManifestEntry,
  OneDriveManifestRepository,
  OneDriveSnapshotManifest,
} from '@wisecom/atlas-types';
import type { DriveTrackingState } from '@/services/backup/delta-item-processor';
import type { DriveBackupRun, DriveRunIdentity } from '@/services/backup/drive-backup-run';
import {
  count_file_entries,
  records_file_content,
} from '@wisecom/atlas-drive/shared/manifest-entries/entry-kind';

export { accumulate_version_stats } from '@wisecom/atlas-drive/versioning/version-stats';

/** The counts and verdict every OneDrive backup result reports, whether or not it wrote a snapshot. */
export interface DriveRunFigures {
  drives_scanned: number;
  files_stored: number;
  files_deduplicated: number;
  deleted_items: number;
  versions_stored: number;
  versions_unavailable: number;
  errors: string[];
  warnings: string[];
  interrupted: boolean;
  healthy: boolean;
}

/** The figures of a run that scanned nothing, carrying the verdict it reports. */
export function unscanned_run_figures(
  verdict: Pick<DriveRunFigures, 'errors' | 'warnings' | 'interrupted' | 'healthy'>,
): DriveRunFigures {
  return {
    drives_scanned: 0,
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    versions_stored: 0,
    versions_unavailable: 0,
    ...verdict,
  };
}

/** The manifest fields a run takes from its options and clock rather than from its scan. */
export interface DriveSnapshotDetails {
  created_at: Date;
  owner_email?: string | undefined;
  owner_display_name?: string | undefined;
  object_lock?: ManifestObjectLockPolicy | undefined;
}

/** The repositories and lease a run commits its snapshot through. */
export interface DriveSnapshotStores {
  manifests: OneDriveManifestRepository;
  file_indexes: OneDriveFileVersionIndexRepository;
  cursors: OneDriveDeltaCursorRepository;
  lease: HeldOwnerLease;
}

/** What a run that created a snapshot commits: the manifest, its entries, cursor and version rows. */
export interface DriveSnapshotCommit {
  snapshot: OneDriveSnapshotManifest;
  entries: OneDriveManifestEntry[];
  cursor: OneDriveDeltaCursor;
  collected_rows: Map<string, OneDriveFileVersionRecord[]>;
}

export function build_deleted_entry(
  item: OneDriveDeltaItem,
  change_type: OneDriveChangeType,
): OneDriveManifestEntry {
  return {
    file_id: item.item_id,
    drive_id: item.drive_id,
    file_name: item.file_name,
    parent_path: item.parent_path,
    size_bytes: item.size_bytes,
    backup_at: new Date().toISOString(),
    change_type,
    ...(item.web_url !== undefined && { web_url: item.web_url }),
    ...(item.last_modified_at !== undefined && { last_modified_at: item.last_modified_at }),
    ...(item.etag !== undefined && { etag: item.etag }),
    ...(item.file_system_info !== undefined && { file_system_info: item.file_system_info }),
    ...(item.created_by !== undefined && { created_by: item.created_by }),
    ...(item.last_modified_by !== undefined && { last_modified_by: item.last_modified_by }),
  };
}

export function build_stored_entry(
  item: OneDriveDeltaItem,
  storage_key: string,
  checksum: string,
  change_type: OneDriveChangeType,
): OneDriveManifestEntry {
  return {
    file_id: item.item_id,
    drive_id: item.drive_id,
    file_name: item.file_name,
    parent_path: item.parent_path,
    size_bytes: item.size_bytes,
    storage_key,
    checksum,
    backup_at: new Date().toISOString(),
    change_type,
    ...(item.web_url !== undefined && { web_url: item.web_url }),
    ...(item.last_modified_at !== undefined && { last_modified_at: item.last_modified_at }),
    ...(item.etag !== undefined && { etag: item.etag }),
    ...(item.file_system_info !== undefined && { file_system_info: item.file_system_info }),
    ...(item.created_by !== undefined && { created_by: item.created_by }),
    ...(item.last_modified_by !== undefined && { last_modified_by: item.last_modified_by }),
  };
}

/** Builds the snapshot manifest a run writes for its entries. */
export function build_snapshot_manifest(
  run: DriveRunIdentity,
  entries: OneDriveManifestEntry[],
  details: DriveSnapshotDetails,
): OneDriveSnapshotManifest {
  const { tenant_id, owner_id, snapshot_id } = run;
  const { created_at, owner_email, owner_display_name, object_lock } = details;
  return {
    id: `${owner_id}-${snapshot_id}`,
    tenant_id,
    owner_id,
    ...(owner_email !== undefined && { owner_email }),
    ...(owner_display_name !== undefined && { owner_display_name }),
    snapshot_id,
    created_at,
    total_files: count_file_entries(entries),
    total_size_bytes: entries.reduce((sum, entry) => sum + entry.size_bytes, 0),
    ...(object_lock !== undefined && { object_lock }),
    entries,
  };
}

/**
 * Builds the delta cursor a run saves. `snapshot_id` is the snapshot the run wrote or left as the
 * newest, or `null` when the owner has none: the next run resumes the cursor only while that
 * snapshot's manifest still exists (issue #725).
 */
export function build_delta_cursor(
  run: Pick<DriveBackupRun, 'owner_id' | 'delta_link_by_drive' | 'versions' | 'folder_scope'>,
  tracking: Required<DriveTrackingState>,
  failed_items: NonNullable<OneDriveDeltaCursor['failed_items']>,
  snapshot_id: string | null,
): OneDriveDeltaCursor {
  const { owner_id, delta_link_by_drive, versions, folder_scope } = run;
  return {
    owner_id,
    delta_link_by_drive,
    ...tracking,
    version_watermark_by_file_id: versions.watermarks,
    pending_versions_by_file_id: versions.pending,
    failed_items,
    ...(folder_scope !== undefined ? { folder_scope } : {}),
    updated_at: new Date().toISOString(),
    snapshot_id,
  };
}

/**
 * Builds the result of a run that created no snapshot. `cursor_updated` says whether the run saved
 * its delta cursor: a run cancelled before its scan finished writes none (issue #693).
 */
export function build_empty_result(
  owner_id: string,
  figures: DriveRunFigures,
  cursor_updated: boolean,
  no_snapshot_reason?: NoSnapshotReason,
): OneDriveBackupResult {
  const { drives_scanned, files_stored, files_deduplicated, deleted_items } = figures;
  const { versions_stored, versions_unavailable, errors, warnings, interrupted, healthy } = figures;
  return {
    owner_id,
    snapshot: undefined,
    interrupted,
    summary: {
      drives_scanned,
      files_changed: 0,
      files_stored,
      files_deduplicated,
      deleted_items,
      cursor_updated,
      snapshot_created: false,
      ...(no_snapshot_reason !== undefined && { no_snapshot_reason }),
      versions_stored,
      versions_unavailable,
      errors,
      warnings,
      healthy,
    },
  };
}

/**
 * Folds manifest entries and version downloads into per-file groups for the run's single index
 * object. Only entries that recorded file content start a row: a folder entry or a sharing-only
 * change has no version of its own.
 */
export function build_run_version_indexes(
  run: Pick<DriveRunIdentity, 'owner_id' | 'snapshot_id'>,
  entries: OneDriveManifestEntry[],
  collected_rows: Map<string, OneDriveFileVersionRecord[]>,
): OneDriveFileVersionIndex[] {
  const { owner_id, snapshot_id } = run;
  const versions_by_file = new Map<string, OneDriveFileVersionRecord[]>();
  const add = (file_id: string, record: OneDriveFileVersionRecord): void => {
    const rows = versions_by_file.get(file_id);
    if (rows) rows.push(record);
    else versions_by_file.set(file_id, [record]);
  };
  for (const entry of entries.filter(records_file_content)) {
    add(entry.file_id, {
      snapshot_id,
      backup_at: entry.backup_at,
      drive_id: entry.drive_id,
      file_name: entry.file_name,
      parent_path: entry.parent_path,
      size_bytes: entry.size_bytes,
      change_type: entry.change_type,
      ...(entry.web_url !== undefined ? { web_url: entry.web_url } : {}),
      ...(entry.storage_key !== undefined ? { storage_key: entry.storage_key } : {}),
      ...(entry.checksum !== undefined ? { checksum: entry.checksum } : {}),
      ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
      ...(entry.last_modified_at !== undefined ? { last_modified_at: entry.last_modified_at } : {}),
    });
  }
  for (const [file_id, rows] of collected_rows) {
    for (const row of rows) add(file_id, row);
  }
  return [...versions_by_file.entries()].map(([file_id, versions]) => ({
    file_id,
    owner_id,
    versions,
  }));
}

/** Builds the success result after snapshot persistence. */
export function build_success_result(
  owner_id: string,
  snapshot: OneDriveSnapshotManifest,
  figures: DriveRunFigures,
): OneDriveBackupResult {
  const { drives_scanned, files_stored, files_deduplicated, deleted_items } = figures;
  const { versions_stored, versions_unavailable, errors, warnings, interrupted, healthy } = figures;
  return {
    owner_id,
    snapshot,
    interrupted,
    summary: {
      drives_scanned,
      files_changed: snapshot.entries.length,
      files_stored,
      files_deduplicated,
      deleted_items,
      cursor_updated: true,
      snapshot_created: true,
      versions_stored,
      versions_unavailable,
      errors,
      warnings,
      healthy,
    },
  };
}

/**
 * Saves the snapshot manifest, the run's version index and the delta cursor. Each write is
 * preceded by a lease check, so a run that lost its owner commits nothing (issue #623).
 */
export async function persist_snapshot_backup(
  run: Pick<DriveBackupRun, 'ctx' | 'owner_id'>,
  stores: DriveSnapshotStores,
  commit: DriveSnapshotCommit,
): Promise<void> {
  const { ctx, owner_id } = run;
  const { manifests, file_indexes, cursors, lease } = stores;
  const { snapshot, entries, cursor, collected_rows } = commit;
  const index_scope = { owner_id, snapshot_id: snapshot.snapshot_id };
  lease.assert_held();
  await manifests.save(ctx, snapshot, lease);
  await file_indexes.write_run_index(
    ctx,
    owner_id,
    snapshot.snapshot_id,
    build_run_version_indexes(index_scope, entries, collected_rows),
  );
  lease.assert_held();
  await cursors.save(ctx, cursor);
}
