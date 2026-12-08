// Not shared with the SharePoint copy yet (#306, re-measured in #1041): 585 lines combined without
// this comment, about 92 differing when compared function by function. Most of that is drift rather
// than provider identity: `build_success_result` takes a scan-figures object in SharePoint and
// positional counts in OneDrive (about 41), the cursor tracking type differs (about 17, besides
// OneDrive's `folder_scope`), SharePoint alone has `build_package_warnings`, and
// `build_empty_result` orders its parameters differently. `build_snapshot_manifest` differs only in
// `owner_email` or `site_url`. `persist_snapshot_backup` is identical but writes through this
// provider's repository ports. #1070 tracks aligning the signatures so the common part can move to
// drive.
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
  TenantContext,
} from '@wisecom/atlas-types';
import type { RunVersionCollector } from '@/services/versioning/version-sync';
import type { DriveTrackingState } from '@/services/backup/delta-item-processor';
import { count_file_entries, records_file_content } from '@wisecom/atlas-drive/shared/entry-kind';

export { accumulate_version_stats } from '@wisecom/atlas-drive/versioning/version-stats';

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

export function build_snapshot_manifest(
  tenant_id: string,
  owner_id: string,
  entries: OneDriveManifestEntry[],
  snapshot_id: string,
  created_at: Date,
  owner_email?: string,
  owner_display_name?: string,
  object_lock?: ManifestObjectLockPolicy,
): OneDriveSnapshotManifest {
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
  owner_id: string,
  delta_link_by_drive: Record<string, string>,
  tracking: Required<DriveTrackingState>,
  failed_items: NonNullable<OneDriveDeltaCursor['failed_items']>,
  versions: Pick<RunVersionCollector, 'watermarks' | 'pending'>,
  folder_scope: string | undefined,
  snapshot_id: string | null,
): OneDriveDeltaCursor {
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
  drives_scanned: number,
  files_stored: number,
  files_deduplicated: number,
  deleted_items: number,
  versions_stored: number,
  versions_unavailable: number,
  errors: string[],
  warnings: string[],
  interrupted: boolean,
  healthy: boolean,
  cursor_updated: boolean,
  no_snapshot_reason?: NoSnapshotReason,
): OneDriveBackupResult {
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
  owner_id: string,
  snapshot_id: string,
  entries: OneDriveManifestEntry[],
  collected_rows: Map<string, OneDriveFileVersionRecord[]>,
): OneDriveFileVersionIndex[] {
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
  drives_scanned: number,
  files_stored: number,
  files_deduplicated: number,
  deleted_items: number,
  versions_stored: number,
  versions_unavailable: number,
  errors: string[],
  warnings: string[],
  interrupted: boolean,
  healthy: boolean,
): OneDriveBackupResult {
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

/** Saves snapshot manifest, the run's single version index object, and the delta cursor. */
/**
 * Saves the snapshot manifest, the run's version index and the delta cursor. Each write is
 * preceded by a lease check, so a run that lost its owner commits nothing (issue #623).
 */
export async function persist_snapshot_backup(
  manifests: OneDriveManifestRepository,
  file_indexes: OneDriveFileVersionIndexRepository,
  cursors: OneDriveDeltaCursorRepository,
  ctx: TenantContext,
  lease: HeldOwnerLease,
  owner_id: string,
  snapshot: OneDriveSnapshotManifest,
  entries: OneDriveManifestEntry[],
  cursor: OneDriveDeltaCursor,
  collected_rows: Map<string, OneDriveFileVersionRecord[]>,
): Promise<void> {
  lease.assert_held();
  await manifests.save(ctx, snapshot, lease);
  await file_indexes.write_run_index(
    ctx,
    owner_id,
    snapshot.snapshot_id,
    build_run_version_indexes(owner_id, snapshot.snapshot_id, entries, collected_rows),
  );
  lease.assert_held();
  await cursors.save(ctx, cursor);
}
