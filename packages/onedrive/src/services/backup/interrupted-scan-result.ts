import { finish_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import type { OneDriveBackupOptions, OneDriveBackupResult } from '@wisecom/atlas-types';
import { build_empty_result, unscanned_run_figures } from '@/services/backup/backup-builders';

/**
 * The result of an owner backup cancelled before its scan finished: no snapshot, and the delta
 * cursor is untouched. Emits the closing progress events for it.
 */
export function interrupted_before_scan(
  owner_id: string,
  options: OneDriveBackupOptions,
): OneDriveBackupResult {
  finish_operation_progress(options, 'backup', 'onedrive', 0, 0, true);
  const figures = unscanned_run_figures({
    errors: [],
    warnings: [],
    interrupted: true,
    healthy: false,
  });
  return build_empty_result(owner_id, figures, false);
}
