import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { append_recrawl_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { track_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/tombstone-tracking';
import type { OneDriveDrive, OneDriveManifestRepository } from '@wisecom/atlas-types';
import {
  scan_all_drives,
  type DriveScanAccumulators,
} from '@/services/backup/backup-drive-processor';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import { is_path_within_folder_scope } from '@/services/backup/folder-scope';
import { is_scope_folder_missing } from '@/services/backup/folder-scope-crossing';

/** A finished scan, and the damaged manifests its re-crawl comparison left out. */
export interface DriveBackupScan {
  readonly result: DriveScanAccumulators;
  readonly skipped_manifests: string[];
}

/**
 * Scans every drive, adds a tombstone for each file a completed re-crawl no longer lists, reports
 * the run as finalizing, and marks the scan interrupted when the caller asked the run to stop.
 */
export async function scan_backup_run(
  manifests: OneDriveManifestRepository,
  run: DriveBackupRun,
  drives: OneDriveDrive[],
): Promise<DriveBackupScan> {
  const { ctx, owner_id, folder_scope, control } = run;
  const scan_result = await scan_all_drives(run, drives);
  const listed_entries = scan_result.entries.length;
  report_unmatched_folder_scope(run, drives, scan_result);
  const skipped_manifests = await append_recrawl_tombstones(
    scan_result,
    () => manifests.list_readable_snapshots_by_owner(ctx, owner_id),
    (entry) =>
      folder_scope === undefined || is_path_within_folder_scope(entry.parent_path, folder_scope),
    folder_scope !== undefined,
  );
  track_tombstones(run.tracking_state, scan_result.entries.slice(listed_entries));
  emit_operation_progress(control, {
    operation: 'backup',
    workload: 'onedrive',
    phase: 'finalizing',
    processed: scan_result.items_processed,
  });
  scan_result.interrupted ||= control.should_interrupt?.() === true;
  return { result: scan_result, skipped_manifests };
}

/**
 * Adds an error to the scan when the run's folder scope names no folder of any drive, which the
 * run would otherwise report as a healthy backup with no changes (issue #1166). Says nothing when a
 * drive was not read to its end, because its folders are then not all known.
 */
function report_unmatched_folder_scope(
  run: DriveBackupRun,
  drives: readonly OneDriveDrive[],
  scan_result: DriveScanAccumulators,
): void {
  const { folder_scope, tracking_state } = run;
  if (folder_scope === undefined || drives.length === 0) return;
  if (scan_result.interrupted || scan_result.errors.length > 0) return;
  const index = tracking_state.folder_by_item_id ?? {};
  if (!drives.every(({ drive_id }) => is_scope_folder_missing(index, drive_id, folder_scope))) {
    return;
  }
  scan_result.errors.push(
    `Folder scope "${folder_scope}" matches no folder in this OneDrive, so nothing new is backed ` +
      'up. The folder may have been renamed, moved or deleted, or the path is spelled differently ' +
      '(upper and lower case count)',
  );
}
