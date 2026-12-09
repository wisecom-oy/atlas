// Binds OneDrive's values to the drive builders in `@wisecom/atlas-drive/backup/snapshot-build`
// and `run-outcome/backup-result` (#306, #1070). What stays per provider is values, not behaviour:
// the owning segment is `owner_id`, the manifest labels are `owner_email` and `owner_display_name`,
// the scanned count is `drives_scanned`, entries carry no placement after `drive_id`, and the
// cursor records `folder_scope` for a run limited to one folder. SharePoint has the same file with
// its own values. The OneNote package warnings are shared too, in
// `run-outcome/package-item-reporter`.
import type {
  NoSnapshotReason,
  OneDriveBackupResult,
  OneDriveChangeType,
  OneDriveDeltaCursor,
  OneDriveDeltaItem,
  OneDriveFileVersionIndex,
  OneDriveFileVersionRecord,
  OneDriveManifestEntry,
  OneDriveSnapshotManifest,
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
import type { DriveBackupRun, DriveRunIdentity } from '@/services/backup/drive-backup-run';

export { accumulate_version_stats } from '@wisecom/atlas-drive/versioning/version-stats';

/** The field that names the owning segment in what a OneDrive run writes. */
type OwnerField = { owner_id: string };

/** The counts and verdict every OneDrive backup result reports, whether or not it wrote a snapshot. */
export interface DriveRunFigures extends DriveRunCounts {
  readonly drives_scanned: number;
}

/** The manifest fields a run takes from its options and clock rather than from its scan. */
export interface DriveSnapshotDetails extends DriveSnapshotStamp {
  readonly owner_email?: string | undefined;
  readonly owner_display_name?: string | undefined;
}

/** The repositories and lease a run commits its snapshot through. */
export type DriveSnapshotStores = SnapshotStoresOf<
  OneDriveSnapshotManifest,
  OwnerField,
  OneDriveDeltaCursor
>;

/** What a run that created a snapshot commits: the manifest, its entries, cursor and version rows. */
export type DriveSnapshotCommit = SnapshotCommitOf<OneDriveSnapshotManifest, OneDriveDeltaCursor>;

/** The owner a run belongs to, as the drive builders name it. */
function owner_segment(owner_id: string): DriveOwnerSegment<OwnerField> {
  return { id: owner_id, field: { owner_id } };
}

/** The owner a result reports on and the drives the run scanned. */
function result_subject(
  owner_id: string,
  figures: DriveRunFigures,
): DriveResultSubject<OwnerField, { drives_scanned: number }> {
  return { owner: owner_segment(owner_id), scanned: { drives_scanned: figures.drives_scanned } };
}

/** The figures of a run that scanned nothing, carrying the verdict it reports. */
export function unscanned_run_figures(
  verdict: Pick<DriveRunFigures, 'errors' | 'warnings' | 'interrupted' | 'healthy'>,
): DriveRunFigures {
  return { drives_scanned: 0, ...unscanned_drive_run_counts(verdict) };
}

/** Builds the entry that records a deleted item. */
export function build_deleted_entry(
  item: OneDriveDeltaItem,
  change_type: OneDriveChangeType,
): OneDriveManifestEntry {
  return build_drive_item_entry(item, change_type, {});
}

/** Builds the entry for an item whose content the run stored. */
export function build_stored_entry(
  item: OneDriveDeltaItem,
  storage_key: string,
  checksum: string,
  change_type: OneDriveChangeType,
): OneDriveManifestEntry {
  return build_drive_stored_entry(item, storage_key, checksum, change_type, {});
}

/** Builds the snapshot manifest a run writes for its entries. */
export function build_snapshot_manifest(
  run: DriveRunIdentity,
  entries: OneDriveManifestEntry[],
  details: DriveSnapshotDetails,
): OneDriveSnapshotManifest {
  const { owner_email, owner_display_name } = details;
  const labels = {
    ...(owner_email !== undefined && { owner_email }),
    ...(owner_display_name !== undefined && { owner_display_name }),
  };
  return build_drive_snapshot_manifest(run, owner_segment(run.owner_id), labels, entries, details);
}

/**
 * Builds the delta cursor a run saves, recording the folder scope its delta links were advanced
 * under. `snapshot_id` binds the cursor to a snapshot as in `build_drive_delta_cursor` (#725).
 */
export function build_delta_cursor(
  run: Pick<DriveBackupRun, 'owner_id' | 'delta_link_by_drive' | 'versions' | 'folder_scope'>,
  tracking: Required<DriveCursorTracking>,
  failed_items: NonNullable<OneDriveDeltaCursor['failed_items']>,
  snapshot_id: string | null,
): OneDriveDeltaCursor {
  const { owner_id, folder_scope } = run;
  const scope = folder_scope !== undefined ? { folder_scope } : {};
  const ownership = { owner: owner_segment(owner_id), scope };
  return build_drive_delta_cursor(ownership, run, tracking, failed_items, snapshot_id);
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
  const subject = result_subject(owner_id, figures);
  return build_drive_empty_result(subject, figures, cursor_updated, no_snapshot_reason);
}

/** Folds the run's manifest entries and version downloads into its per-file index rows. */
export function build_run_version_indexes(
  run: Pick<DriveRunIdentity, 'owner_id' | 'snapshot_id'>,
  entries: OneDriveManifestEntry[],
  collected_rows: Map<string, OneDriveFileVersionRecord[]>,
): OneDriveFileVersionIndex[] {
  const owner = owner_segment(run.owner_id);
  return build_drive_run_version_indexes(owner, run.snapshot_id, entries, collected_rows);
}

/** Builds the success result after snapshot persistence. */
export function build_success_result(
  owner_id: string,
  snapshot: OneDriveSnapshotManifest,
  figures: DriveRunFigures,
): OneDriveBackupResult {
  return build_drive_success_result(result_subject(owner_id, figures), snapshot, figures);
}

/** Saves the manifest, version index and cursor under the run's lease, as the drive code does. */
export async function persist_snapshot_backup(
  run: Pick<DriveBackupRun, 'ctx' | 'owner_id'>,
  stores: DriveSnapshotStores,
  commit: DriveSnapshotCommit,
): Promise<void> {
  const owner = owner_segment(run.owner_id);
  await persist_drive_snapshot_backup({ ctx: run.ctx, owner }, stores, commit);
}
