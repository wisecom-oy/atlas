import type { OneDriveDrive } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { DriveRecrawl } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import type {
  DriveScanAccumulators,
  SingleDriveResult,
} from '@/services/backup/backup-drive-processor';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import { append_all } from '@wisecom/atlas-core/utils/append-all';

/**
 * Starts a scan's accumulators empty, carrying a copy of the resumed cursor's failed-item ledger and
 * the run's own version rows.
 */
export function create_scan_accumulators(
  run: Pick<DriveBackupRun, 'previous_cursor' | 'versions'>,
): DriveScanAccumulators {
  return {
    entries: [],
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    failed_items: { ...(run.previous_cursor?.failed_items ?? {}) },
    errors: [],
    drives_scanned: 0,
    items_processed: 0,
    files_processed: 0,
    interrupted: false,
    package_report: { notebooks_detected: 0, section_files_backed_up: 0, warnings: [] },
    version_rows: run.versions.rows,
    recrawls: [],
  };
}

/** Folds one drive's outcome into the run accumulators and the delta link map. */
export function accumulate_drive_result(
  accumulators: DriveScanAccumulators,
  delta_link_by_drive: Record<string, string>,
  drive: OneDriveDrive,
  drive_result: SingleDriveResult,
  recrawl: DriveRecrawl | undefined,
): void {
  if (recrawl) accumulators.recrawls.push(recrawl);
  append_all(accumulators.entries, drive_result.entries);
  accumulators.files_stored += drive_result.files_stored;
  accumulators.files_deduplicated += drive_result.files_deduplicated;
  accumulators.deleted_items += drive_result.deleted_items;
  accumulators.failed_items = drive_result.failed_items;
  accumulators.interrupted ||= drive_result.interrupted;

  if (!drive_result.interrupted && drive_result.delta_link) {
    delta_link_by_drive[drive.drive_id] = drive_result.delta_link;
  }
  if (drive_result.errors.length > 0) {
    logger.warn(
      `Drive ${drive.drive_id}: ${drive_result.errors.length} item(s) failed; ` +
        `delta advanced and failures recorded for retry`,
    );
  }
}
