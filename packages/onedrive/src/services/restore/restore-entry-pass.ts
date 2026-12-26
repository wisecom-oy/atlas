import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { stop_restore_on_refusal } from '@wisecom/atlas-drive/restore/restore-run-refusal';
import { stop_failed_restore } from '@wisecom/atlas-drive/restore/storage-read-failure';
import type { OutcomeUnknownFile } from '@wisecom/atlas-types';
import {
  restore_onedrive_file_entry,
  type FileRestoreOutcome,
} from '@/services/restore/restore-file-entry';
import { restore_onedrive_item_metadata } from '@/services/restore/restore-item-metadata';
import type { OneDriveRestoreRun, RestoreFileCounts } from '@/services/restore/restore-run';

/**
 * Restores each selected file into the drive its router names, stopping at an interrupt, at a
 * cancelled file, or at a failure of the whole run: a refusal of every restore write, or of storage.
 * Reports progress after each file.
 */
export async function restore_selected_files(run: OneDriveRestoreRun): Promise<RestoreFileCounts> {
  const { options, selection } = run;
  const restorable = selection.files;
  let files_restored = 0;
  let files_skipped = 0;
  for (const entry of restorable) {
    if (options.should_interrupt?.() === true || options.abort_signal?.aborted === true) break;
    const routed = run.resolve_target_drive(entry);
    if (routed.error !== undefined) {
      files_skipped++;
      run.errors.push(routed.error);
      continue;
    }
    const result = await restore_onedrive_file_entry(
      run.connector,
      run.ctx,
      entry,
      {
        drive: { tenant_id: run.tenant_id, owner_id: run.target_owner, drive_id: routed.drive_id },
        folder_ids: run.folder_ids,
        refusals: run.refusals,
        conflict: run.conflict,
        root: run.restore_root,
        file_name: options.rename_to ?? entry.file_name,
      },
      run.sharing,
    ).catch((err: unknown) => stop_failed_restore('onedrive', files_restored, err));
    // Recorded before a cancellation too: a file whose final chunk may have landed is still named
    // when Ctrl+C cut its restore short (issue #892).
    record_file_failure(result, run.errors, run.outcome_unknown);
    // Cut short by Ctrl+C: neither restored nor skipped, so the count reads as interrupted.
    if (result.cancelled === true) break;
    if (result.restored) files_restored++;
    else files_skipped++;
    emit_operation_progress(options, {
      operation: 'restore',
      workload: 'onedrive',
      phase: 'processing',
      processed: files_restored + files_skipped,
      total: restorable.length,
      current: entry.file_name,
    });
  }
  const { missing_grant } = run.refusals;
  if (missing_grant !== undefined && files_restored + files_skipped === restorable.length) {
    stop_restore_on_refusal('onedrive', files_restored, missing_grant);
  }
  return { files_restored, files_skipped };
}

/**
 * Reapplies the selected folders' metadata once every file was handled, adding its errors to the
 * run's. With files left over it restores none. Returns whether the folder pass was interrupted.
 */
export async function restore_selected_metadata(
  run: OneDriveRestoreRun,
  files_done: boolean,
): Promise<boolean> {
  const { tenant_id, target_owner, restore_root, folder_ids, refusals, resolve_target_drive } = run;
  const metadata = await restore_onedrive_item_metadata(
    run.connector,
    files_done ? run.selection.item_metadata : [],
    { tenant_id, target_owner, restore_root, folder_ids, refusals, resolve_target_drive },
    run.sharing,
    run.options,
  );
  append_all(run.errors, metadata.errors);
  return metadata.interrupted;
}

/**
 * Records a file's error line, and the file as possibly present in the target when its upload may
 * have committed (issue #893).
 */
function record_file_failure(
  result: FileRestoreOutcome,
  errors: string[],
  outcome_unknown: OutcomeUnknownFile[],
): void {
  if (result.error !== undefined) errors.push(result.error);
  if (result.outcome_unknown !== undefined) outcome_unknown.push(result.outcome_unknown);
}
