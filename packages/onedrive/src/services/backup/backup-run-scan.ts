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
