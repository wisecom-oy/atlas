import { finish_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { with_unreadable_keys } from '@wisecom/atlas-core/services/shared/stored-objects/unreadable-object-report';
import { folder_colors_not_restored } from '@wisecom/atlas-drive/restore/folder-color-restore';
import { count_created_folders } from '@wisecom/atlas-drive/restore/folder-path';
import { with_unmatched_file_filters } from '@wisecom/atlas-drive/shared/manifest-entries/entry-filter';
import type { OneDriveRestoreResult } from '@wisecom/atlas-types';
import type { OneDriveRestoreRun, RestoreFileCounts } from '@/services/restore/restore-run';

/** Builds the interrupted result returned before restore work starts. */
export function empty_restore_result(snapshot_id: string): OneDriveRestoreResult {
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
  run: OneDriveRestoreRun,
  counts: RestoreFileCounts,
  stopped_early: boolean,
  unreadable_keys: readonly string[],
): OneDriveRestoreResult {
  const { options, selection } = run;
  const { files_restored, files_skipped } = counts;
  const folders_created = count_created_folders(run.folder_ids);
  const interrupted = finish_operation_progress(
    options,
    'restore',
    'onedrive',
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
