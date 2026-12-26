import type { SharePointManifestEntry } from '@wisecom/atlas-types';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { stop_restore_on_refusal } from '@wisecom/atlas-drive/restore/restore-run-refusal';
import { stop_failed_restore } from '@wisecom/atlas-drive/restore/storage-read-failure';
import { resolve_entry_destination } from '@/services/restore/entry-routing';
import { restore_sharepoint_file_entry } from '@/services/restore/restore-file-entry';
import { restore_sharepoint_item_metadata } from '@/services/restore/restore-item-metadata';
import { is_run_interrupted } from '@/services/restore/restore-result';
import { find_superseded_files } from '@/services/restore/superseded-files';
import type { RestoreFileCounts, SharePointRestoreRun } from '@/services/restore/restore-run';

/**
 * Restores each selected file into the library its routing names, stopping at an interrupt, at a
 * cancelled file, or at a failure of the whole run: a refusal of every restore write, or of storage.
 * Reports progress after each file.
 */
export async function restore_selected_files(
  run: SharePointRestoreRun,
): Promise<RestoreFileCounts> {
  const { options, selection, errors } = run;
  const restorable = selection.files;
  let files_restored = 0;
  let files_skipped = 0;
  const superseded =
    run.conflict === 'replace' ? find_superseded_files(restorable, run.routing, errors) : undefined;
  for (const entry of restorable) {
    if (is_run_interrupted(options)) break;
    const outcome = await restore_routed_file(run, entry, superseded?.has(entry) === true).catch(
      (err: unknown) => stop_failed_restore('sharepoint', files_restored, err),
    );
    // Cut short by Ctrl+C: neither restored nor skipped, so the count reads as interrupted.
    if (outcome === 'cancelled') break;
    if (outcome === 'restored') files_restored++;
    else files_skipped++;
    emit_operation_progress(options, {
      operation: 'restore',
      workload: 'sharepoint',
      phase: 'processing',
      processed: files_restored + files_skipped,
      total: restorable.length,
      current: entry.file_name,
    });
  }
  const { missing_grant } = run.refusals;
  if (missing_grant !== undefined && files_restored + files_skipped === restorable.length) {
    stop_restore_on_refusal('sharepoint', files_restored, missing_grant);
  }
  return { files_restored, files_skipped };
}

/**
 * Reapplies the selected folders' metadata once every file was handled, adding its errors to the
 * run's. With files left over it does nothing. Returns whether the folder pass was interrupted.
 */
export async function restore_selected_metadata(
  run: SharePointRestoreRun,
  files_done: boolean,
): Promise<boolean> {
  const { tenant_id, target_site, restore_root, folder_ids, refusals, routing, errors } = run;
  return (
    files_done &&
    (await restore_sharepoint_item_metadata(
      run.connector,
      run.selection.item_metadata,
      {
        tenant_id,
        target_site,
        restore_root,
        folder_ids,
        refusals,
        resolve_destination: (entry) => resolve_entry_destination(entry, routing, errors),
      },
      run.sharing,
      run.options,
      errors,
    ))
  );
}

/**
 * Restores one file into the library its routing names. A superseded file, or one without a
 * library to go to, is skipped with its error recorded.
 */
async function restore_routed_file(
  run: SharePointRestoreRun,
  entry: SharePointManifestEntry,
  is_superseded: boolean,
): ReturnType<typeof restore_sharepoint_file_entry> {
  const { errors, outcome_unknown } = run;
  if (is_superseded) {
    errors.push(describe_superseded_file(entry));
    return 'skipped';
  }
  const drive_id = resolve_entry_destination(entry, run.routing, errors);
  if (!drive_id) return 'skipped';
  return restore_sharepoint_file_entry(
    run.connector,
    run.ctx,
    entry,
    {
      library: { tenant_id: run.tenant_id, owner_id: run.target_site, drive_id },
      conflict: run.conflict,
      folder_ids: run.folder_ids,
      refusals: run.refusals,
      root: run.restore_root,
      file_name: run.options.rename_to ?? entry.file_name,
    },
    { errors, outcome_unknown },
    run.sharing,
  );
}

/** Explains why a file of a removed library was not written. */
function describe_superseded_file(entry: SharePointManifestEntry): string {
  const path = `${entry.parent_path === '/' ? '' : entry.parent_path}/${entry.file_name}`;
  return (
    `${path}: skipped the version from deleted library ${entry.drive_id}, because the snapshot ` +
    `holds a newer file at the same path and conflicts are replaced`
  );
}
