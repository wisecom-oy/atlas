import { finish_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { with_unreadable_keys } from '@wisecom/atlas-core/services/shared/stored-objects/unreadable-object-report';
import { folder_colors_not_restored } from '@wisecom/atlas-drive/restore/folder-color-restore';
import { count_created_folders } from '@wisecom/atlas-drive/restore/folder-path';
import { with_unmatched_file_filters } from '@wisecom/atlas-drive/shared/manifest-entries/entry-filter';
import type { SharePointRestoreOptions, SharePointRestoreResult } from '@wisecom/atlas-types';
import type { RestoreFileCounts, SharePointRestoreRun } from '@/services/restore/restore-run';

/** True once the caller asked the run to stop, by flag or by abort signal. */
export function is_run_interrupted(options: SharePointRestoreOptions): boolean {
  return options.should_interrupt?.() === true || options.abort_signal?.aborted === true;
}

/** The result of a restore that stopped before restoring anything. */
export function empty_restore_result(snapshot_id: string): SharePointRestoreResult {
  return {
    snapshot_id,
    files_restored: 0,
    folders_created: 0,
    files_skipped: 0,
    errors: [],
    outcome_unknown: [],
    interrupted: true,
  };
}

/**
 * Reports the restore as finished or interrupted and builds its result, with the sharing summary,
 * the folder colours it could not restore, the filters that matched nothing and the manifests it
 * could not read.
 */
export function report_restore_outcome(
  run: SharePointRestoreRun,
  counts: RestoreFileCounts,
  stopped_early: boolean,
  unreadable_keys: readonly string[],
): SharePointRestoreResult {
  const { options, selection } = run;
  const { files_restored, files_skipped } = counts;
  const folders_created = count_created_folders(run.folder_ids);
  const interrupted = finish_operation_progress(
    options,
    'restore',
    'sharepoint',
    files_restored + files_skipped,
    selection.files.length,
    stopped_early,
  );

  return with_unreadable_keys(
    with_unmatched_file_filters(
      {
        snapshot_id: options.snapshot_id,
        files_restored,
        folders_created,
        files_skipped,
        errors: run.errors,
        outcome_unknown: run.outcome_unknown,
        interrupted,
        ...run.sharing.tally.summary(),
        ...folder_colors_not_restored(selection.item_metadata),
      },
      selection.unmatched_filters,
    ),
    unreadable_keys,
  );
}
