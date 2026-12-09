// Binds SharePoint's values to the drive builders in `@wisecom/atlas-drive/backup/snapshot-build`
// and `run-outcome/backup-result` (#306, #1070). What stays per provider is values, not behaviour:
// the owning segment is `site_id`, the manifest labels are `site_url` and `site_display_name`, the
// scanned count is `libraries_scanned`, and entries record `library_name` after `drive_id`. The
// cursor has no folder scope. `build_package_warnings` is SharePoint's alone: only document
// libraries report OneNote notebooks. OneDrive has the same file with its own values.
import type {
  NoSnapshotReason,
  SharePointBackupResult,
  SharePointChangeType,
  SharePointDeltaCursor,
  SharePointDeltaItem,
  SharePointFileVersionIndex,
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import {
  build_drive_empty_result,
  build_drive_success_result,
  unscanned_drive_run_counts,
  type DriveResultSubject,
  type DriveRunCounts,
} from '@wisecom/atlas-drive/backup/run-outcome/backup-result';
import {
  build_drive_item_entry,
  build_drive_stored_entry,
} from '@wisecom/atlas-drive/backup/snapshot-build/item-entries';
import type { DriveOwnerSegment } from '@wisecom/atlas-drive/backup/snapshot-build/owner-segment';
import { build_drive_run_version_indexes } from '@wisecom/atlas-drive/backup/snapshot-build/run-version-indexes';
import {
  build_drive_delta_cursor,
  type DriveCursorTracking,
} from '@wisecom/atlas-drive/backup/snapshot-build/saved-delta-cursor';
import {
  persist_drive_snapshot_backup,
  type DriveSnapshotCommit as SnapshotCommitOf,
  type DriveSnapshotStores as SnapshotStoresOf,
} from '@wisecom/atlas-drive/backup/snapshot-build/snapshot-persistence';
import {
  build_drive_snapshot_manifest,
  type DriveSnapshotStamp,
} from '@wisecom/atlas-drive/backup/snapshot-build/snapshot-manifest';
import type { PackageReport } from '@wisecom/atlas-drive/backup/run-outcome/package-item-reporter';
import type { SiteBackupRun, SiteRunIdentity } from '@/services/backup/site-backup-run';

export { accumulate_version_stats } from '@wisecom/atlas-drive/versioning/version-stats';

/** The field that names the owning segment in what a SharePoint run writes. */
type OwnerField = { site_id: string };

/** The counts and verdict every SharePoint backup result reports, whether or not it wrote a snapshot. */
export interface SiteRunFigures extends DriveRunCounts {
  readonly libraries_scanned: number;
}

/** The manifest fields a run takes from its options and clock rather than from its scan. */
export interface SiteSnapshotDetails extends DriveSnapshotStamp {
  readonly site_url?: string | undefined;
  readonly site_display_name?: string | undefined;
}

/** The repositories and lease a run commits its snapshot through. */
export type SiteSnapshotStores = SnapshotStoresOf<
  SharePointSnapshotManifest,
  OwnerField,
  SharePointDeltaCursor
>;

/** What a run that created a snapshot commits: the manifest, its entries, cursor and version rows. */
export type SiteSnapshotCommit = SnapshotCommitOf<
  SharePointSnapshotManifest,
  SharePointDeltaCursor
>;

/** The site a run belongs to, as the drive builders name it. */
function site_segment(site_id: string): DriveOwnerSegment<OwnerField> {
  return { id: site_id, field: { site_id } };
}

/** The site a result reports on and the libraries the run scanned. */
function result_subject(
  site_id: string,
  figures: SiteRunFigures,
): DriveResultSubject<OwnerField, { libraries_scanned: number }> {
  return {
    owner: site_segment(site_id),
    scanned: { libraries_scanned: figures.libraries_scanned },
  };
}

/** The figures of a run that scanned nothing, carrying the verdict it reports. */
export function unscanned_run_figures(
  verdict: Pick<SiteRunFigures, 'errors' | 'warnings' | 'interrupted' | 'healthy'>,
): SiteRunFigures {
  return { libraries_scanned: 0, ...unscanned_drive_run_counts(verdict) };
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

/** Builds the entry that records a deleted item in the library it was in. */
export function build_deleted_entry(
  item: SharePointDeltaItem,
  change_type: SharePointChangeType,
  library_name: string,
): SharePointManifestEntry {
  return build_drive_item_entry(item, change_type, { library_name });
}

/** Builds the entry for an item whose content the run stored, in the library it is in. */
export function build_stored_entry(
  item: SharePointDeltaItem,
  storage_key: string,
  checksum: string,
  change_type: SharePointChangeType,
  library_name: string,
): SharePointManifestEntry {
  return build_drive_stored_entry(item, storage_key, checksum, change_type, { library_name });
}

/** Builds the snapshot manifest a run writes for its entries. */
export function build_snapshot_manifest(
  run: SiteRunIdentity,
  entries: SharePointManifestEntry[],
  details: SiteSnapshotDetails,
): SharePointSnapshotManifest {
  const { site_url, site_display_name } = details;
  const labels = {
    ...(site_url !== undefined && { site_url }),
    ...(site_display_name !== undefined && { site_display_name }),
  };
  return build_drive_snapshot_manifest(run, site_segment(run.site_id), labels, entries, details);
}

/**
 * Builds the delta cursor a run saves. A site backup is never limited to a folder, so the cursor
 * records no scope. `snapshot_id` binds the cursor to a snapshot as in `build_drive_delta_cursor`.
 */
export function build_delta_cursor(
  run: Pick<SiteBackupRun, 'site_id' | 'delta_link_by_drive' | 'versions'>,
  tracking: DriveCursorTracking,
  failed_items: NonNullable<SharePointDeltaCursor['failed_items']>,
  snapshot_id: string | null,
): SharePointDeltaCursor {
  const ownership = { owner: site_segment(run.site_id), scope: {} };
  return build_drive_delta_cursor(ownership, run, tracking, failed_items, snapshot_id);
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
  const subject = result_subject(site_id, figures);
  return build_drive_empty_result(subject, figures, cursor_updated, no_snapshot_reason);
}

/** Folds the run's manifest entries and version downloads into its per-file index rows. */
export function build_run_version_indexes(
  run: Pick<SiteRunIdentity, 'site_id' | 'snapshot_id'>,
  entries: SharePointManifestEntry[],
  collected_rows: Map<string, SharePointFileVersionRecord[]>,
): SharePointFileVersionIndex[] {
  const owner = site_segment(run.site_id);
  return build_drive_run_version_indexes(owner, run.snapshot_id, entries, collected_rows);
}

/** Builds the success result after snapshot persistence. */
export function build_success_result(
  site_id: string,
  snapshot: SharePointSnapshotManifest,
  figures: SiteRunFigures,
): SharePointBackupResult {
  return build_drive_success_result(result_subject(site_id, figures), snapshot, figures);
}

/** Saves the manifest, version index and cursor under the run's lease, as the drive code does. */
export async function persist_snapshot_backup(
  run: Pick<SiteBackupRun, 'ctx' | 'site_id'>,
  stores: SiteSnapshotStores,
  commit: SiteSnapshotCommit,
): Promise<void> {
  const owner = site_segment(run.site_id);
  await persist_drive_snapshot_backup({ ctx: run.ctx, owner }, stores, commit);
}
