import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import type { MailFolder } from '@wisecom/atlas-types';
import {
  failed_folder_result,
  type FolderSyncFailure,
} from '@/services/backup/failed-folder-result';
import { sync_single_folder, type FolderSyncResult } from '@/services/backup/folder-sync-executor';
import type { MailboxSyncRun } from '@/services/backup/mailbox-sync-run';

/** Syncs one folder and updates progress; returns aggregated results or the classified failure. */
export async function sync_single_folder_with_progress(
  run: MailboxSyncRun,
  folder: MailFolder,
  folder_index: number,
  global_processed_before: number,
): Promise<FolderSyncResult & FolderSyncFailure> {
  const { options } = run;
  try {
    const prev_link = run.saved_links[folder.folder_id];
    const result = await sync_single_folder({
      ctx: run.ctx,
      connector: run.connector,
      tenant_id: run.tenant_id,
      owner_id: run.owner_id,
      folder_id: folder.folder_id,
      folder_index,
      folder_total: folder.total_item_count,
      global_total: run.global_total,
      global_processed_before,
      sync_start: run.sync_start,
      progress: run.progress,
      is_interrupted: run.should_interrupt,
      is_hard_stopped: run.should_force_stop,
      operation_control: options,
      ...(prev_link !== undefined ? { prev_delta_link: prev_link } : {}),
      previous_manifest_entries: run.previous_entry_count,
      ...(options.page_size !== undefined ? { page_size: options.page_size } : {}),
      ...(options.object_lock_policy !== undefined
        ? { object_lock_policy: options.object_lock_policy }
        : {}),
    });
    return {
      ...result,
      // Marked here rather than inside the executor: the folder knows where
      // it came from, the message pipeline has no reason to.
      entries:
        folder.is_recoverable_items === true
          ? result.entries.map((entry) => ({ ...entry, recoverable_items: true }))
          : result.entries,
    };
  } catch (err) {
    throw_if_storage_full(err);
    return failed_folder_result(err, options);
  }
}
