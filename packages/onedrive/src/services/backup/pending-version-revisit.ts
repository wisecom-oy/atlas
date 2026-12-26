import { revisit_pending_versions } from '@wisecom/atlas-drive/versioning/pending-version-revisit';
import { accumulate_version_stats } from '@/services/backup/backup-builders';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import { is_path_within_folder_scope } from '@/services/backup/folder-scope';
import { ONEDRIVE_KEYS } from '@/services/shared/storage-keys';

/**
 * Captures the versions still owed by the drive's pending files that this run's delta and retries
 * did not present, and adds the outcome to the run's version totals (issue #1071). A file outside
 * the run's folder scope is left owed. Returns whether the run was interrupted during it.
 */
async function revisit_drive_pending_versions(
  run: DriveBackupRun,
  drive_id: string,
): Promise<boolean> {
  const { connector, ctx, tenant_id, owner_id, control, folder_scope } = run;
  const outcome = await revisit_pending_versions({
    scope: {
      keys: ONEDRIVE_KEYS,
      connector,
      ctx,
      owner_id,
      snapshot_id: run.snapshot_id,
      abort_signal: control.abort_signal,
    },
    drive_id,
    versions: run.versions,
    fetch_item: (item_id) => connector.fetch_item_by_id({ tenant_id, owner_id, drive_id }, item_id),
    in_scope:
      folder_scope === undefined
        ? undefined
        : (item): boolean => is_path_within_folder_scope(item.parent_path, folder_scope),
    should_interrupt: control.should_interrupt,
  });
  accumulate_version_stats(outcome.totals, run.version_stats, run.on_version_stats_update);
  return outcome.interrupted;
}

/**
 * Revisits the drive's pending versions once its items are processed, unless the drive was already
 * cut short. A revisit the run interrupts marks the drive interrupted and drops its new delta link.
 */
export async function finish_drive_pending_versions(
  run: DriveBackupRun,
  drive_id: string,
  result: { interrupted: boolean; delta_link?: string },
): Promise<void> {
  if (result.interrupted) return;
  if (!(await revisit_drive_pending_versions(run, drive_id))) return;
  result.interrupted = true;
  delete result.delta_link;
}
