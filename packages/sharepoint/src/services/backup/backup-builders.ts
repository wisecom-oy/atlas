// Not shared with the OneDrive copy yet (#306, re-measured in #1041). Most of the difference is
// drift rather than provider identity: the cursor tracking type differs (besides OneDrive's
// `folder_scope`), SharePoint alone has `build_package_warnings`, and the result figures name the
// scanned unit (`drives_scanned` or `libraries_scanned`). `build_snapshot_manifest` differs only
// in `owner_email` or `site_url`. `persist_snapshot_backup` is identical but writes through this
// provider's repository ports. #1070 tracks aligning the rest so the common part can move to drive.
import type {
  HeldOwnerLease,
  ManifestObjectLockPolicy,
  NoSnapshotReason,
  SharePointBackupResult,
  SharePointChangeType,
  SharePointDeltaCursor,
  SharePointDeltaCursorRepository,
  SharePointDeltaItem,
  SharePointFileVersionIndex,
  SharePointFileVersionIndexRepository,
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import type { PackageReport } from '@wisecom/atlas-core/services/shared/backup-item-tracking/package-item-reporter';
import type { SiteBackupRun, SiteRunIdentity } from '@/services/backup/site-backup-run';
import {
  count_file_entries,
  records_file_content,
} from '@wisecom/atlas-drive/shared/manifest-entries/entry-kind';

export { accumulate_version_stats } from '@wisecom/atlas-drive/versioning/version-stats';

/** The counts and verdict every SharePoint backup result reports, whether or not it wrote a snapshot. */
export interface SiteRunFigures {
  libraries_scanned: number;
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
  verdict: Pick<SiteRunFigures, 'errors' | 'warnings' | 'interrupted' | 'healthy'>,
): SiteRunFigures {
  return {
    libraries_scanned: 0,
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    versions_stored: 0,
    versions_unavailable: 0,
    ...verdict,
  };
}

/** The manifest fields a run takes from its options and clock rather than from its scan. */
export interface SiteSnapshotDetails {
  created_at: Date;
  site_url?: string | undefined;
  site_display_name?: string | undefined;
  object_lock?: ManifestObjectLockPolicy | undefined;
}

/** The repositories and lease a run commits its snapshot through. */
export interface SiteSnapshotStores {
  manifests: SharePointManifestRepository;
  file_indexes: SharePointFileVersionIndexRepository;
  cursors: SharePointDeltaCursorRepository;
  lease: HeldOwnerLease;
}

/** What a run that created a snapshot commits: the manifest, its entries, cursor and version rows. */
export interface SiteSnapshotCommit {
  snapshot: SharePointSnapshotManifest;
  entries: SharePointManifestEntry[];
  cursor: SharePointDeltaCursor;
  collected_rows: Map<string, SharePointFileVersionRecord[]>;
}

/**
 * Flattens per-library package reports into backup summary warnings.
 *
 * Emits one informational line for the run plus every per-notebook
 * incompleteness warning, so a notebook that lost section files is visible
 * even though its files are stored as ordinary items.
 */
export function build_package_warnings(reports: readonly PackageReport[]): string[] {
  const detected = reports.reduce((n, r) => n + r.notebooks_detected, 0);
  if (detected === 0) return [];
  const sections = reports.reduce((n, r) => n + r.section_files_backed_up, 0);
  return [
    `OneNote notebooks detected: ${detected} (${sections} section file(s) backed up as ordinary files).`,
    ...reports.flatMap((r) => r.warnings),
  ];
}

export function build_deleted_entry(
  item: SharePointDeltaItem,
  change_type: SharePointChangeType,
  library_name: string,
): SharePointManifestEntry {
  return {
    file_id: item.item_id,
    drive_id: item.drive_id,
    library_name,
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
  item: SharePointDeltaItem,
  storage_key: string,
  checksum: string,
  change_type: SharePointChangeType,
  library_name: string,
): SharePointManifestEntry {
  return {
    file_id: item.item_id,
    drive_id: item.drive_id,
    library_name,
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
  run: SiteRunIdentity,
  entries: SharePointManifestEntry[],
  details: SiteSnapshotDetails,
): SharePointSnapshotManifest {
  const { tenant_id, site_id, snapshot_id } = run;
  const { created_at, site_url, site_display_name, object_lock } = details;
  return {
    id: `${site_id}-${snapshot_id}`,
    tenant_id,
    site_id,
    ...(site_url !== undefined && { site_url }),
    ...(site_display_name !== undefined && { site_display_name }),
    snapshot_id,
    created_at,
    total_files: count_file_entries(entries),
    total_size_bytes: entries.reduce((sum, entry) => sum + entry.size_bytes, 0),
    ...(object_lock !== undefined && { object_lock }),
    entries,
  };
}

/** Builds the result of a run that created and persisted a snapshot. */
export function build_success_result(
  site_id: string,
  snapshot: SharePointSnapshotManifest,
  figures: SiteRunFigures,
): SharePointBackupResult {
  const { libraries_scanned, files_stored, files_deduplicated, deleted_items } = figures;
  const { versions_stored, versions_unavailable, errors, warnings, interrupted, healthy } = figures;
  return {
    site_id,
    snapshot,
    interrupted,
    summary: {
      libraries_scanned,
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

/** The change-tracking maps a cursor carries from one run to the next. */
type CursorTracking = Pick<
  SharePointDeltaCursor,
  | 'previous_path_by_file_id'
  | 'previous_name_by_file_id'
  | 'previous_etag_by_file_id'
  | 'previous_kind_by_file_id'
  | 'permission_digest_by_item_id'
>;

/**
 * Builds the delta cursor a run saves. `snapshot_id` is the snapshot the run wrote or left as the
 * newest, or `null` when the site has none: the next run resumes the cursor only while that
 * snapshot's manifest still exists (issue #725).
 */
export function build_delta_cursor(
  run: Pick<SiteBackupRun, 'site_id' | 'delta_link_by_drive' | 'versions'>,
  tracking: CursorTracking,
  failed_items: NonNullable<SharePointDeltaCursor['failed_items']>,
  snapshot_id: string | null,
): SharePointDeltaCursor {
  const { site_id, delta_link_by_drive, versions } = run;
  return {
    site_id,
    delta_link_by_drive,
    ...tracking,
    version_watermark_by_file_id: versions.watermarks,
    pending_versions_by_file_id: versions.pending,
    failed_items,
    updated_at: new Date().toISOString(),
    snapshot_id,
  };
}

/**
 * Builds the result of a run that created no snapshot. `cursor_updated` says whether the run saved
 * its delta cursor: a run cancelled before its scan finished writes none (issue #693).
 */
export function build_empty_result(
  site_id: string,
  figures: SiteRunFigures,
  cursor_updated: boolean,
  no_snapshot_reason?: NoSnapshotReason,
): SharePointBackupResult {
  const { libraries_scanned, files_stored, files_deduplicated, deleted_items } = figures;
  const { versions_stored, versions_unavailable, errors, warnings, interrupted, healthy } = figures;
  return {
    site_id,
    snapshot: undefined,
    interrupted,
    summary: {
      libraries_scanned,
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
  run: Pick<SiteRunIdentity, 'site_id' | 'snapshot_id'>,
  entries: SharePointManifestEntry[],
  collected_rows: Map<string, SharePointFileVersionRecord[]>,
): SharePointFileVersionIndex[] {
  const { site_id, snapshot_id } = run;
  const versions_by_file = new Map<string, SharePointFileVersionRecord[]>();
  const add = (file_id: string, record: SharePointFileVersionRecord): void => {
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
    site_id,
    versions,
  }));
}

/**
 * Saves snapshot manifest, the run's single version index object, and the delta cursor. Each
 * write is preceded by a lease check, so a run that lost its site commits nothing (issue #623).
 */
export async function persist_snapshot_backup(
  run: Pick<SiteBackupRun, 'ctx' | 'site_id'>,
  stores: SiteSnapshotStores,
  commit: SiteSnapshotCommit,
): Promise<void> {
  const { ctx, site_id } = run;
  const { manifests, file_indexes, cursors, lease } = stores;
  const { snapshot, entries, cursor, collected_rows } = commit;
  const index_scope = { site_id, snapshot_id: snapshot.snapshot_id };
  lease.assert_held();
  await manifests.save(ctx, snapshot, lease);
  await file_indexes.write_run_index(
    ctx,
    site_id,
    snapshot.snapshot_id,
    build_run_version_indexes(index_scope, entries, collected_rows),
  );
  lease.assert_held();
  await cursors.save(ctx, cursor);
}
