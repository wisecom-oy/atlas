import type { BackupProgressReporter, SyncOptions, SyncResult } from '@wisecom/atlas-types';
import {
  build_manifest,
  create_pending_snapshot,
  mark_snapshot_completed,
  resolve_sync_mode,
} from '@/services/backup/snapshot-manifest-builder';
import type { BackupMailbox } from '@/services/backup/mailbox-sync-run';

/** Builds a zero-work result for a backup cancelled before it read any folder; nothing is stored. */
export function build_interrupted_result(mailbox: BackupMailbox, options: SyncOptions): SyncResult {
  const pending = create_pending_snapshot(mailbox, {
    owner_email: options.owner_email,
    owner_display_name: options.owner_display_name,
  });
  const snapshot = mark_snapshot_completed(pending, 0);
  return {
    snapshot,
    manifest: build_manifest(
      snapshot,
      [],
      {},
      {
        owner_email: options.owner_email,
        owner_display_name: options.owner_display_name,
      },
    ),
    mode: resolve_sync_mode(options.force_full, {}),
    interrupted: true,
    snapshot_stored: false,
    summary: {
      stored: 0,
      deduplicated: 0,
      attachments_stored: 0,
      processed: 0,
      folder_errors: [],
      folder_failures: [],
      warnings: [],
      interrupted: true,
      completed_folder_count: 0,
      total_folder_count: 0,
      elapsed_ms: 0,
      excluded_folders: [],
      reactions_not_captured: 0,
    },
  };
}

/** Marks pending dashboard rows and preserves the interruption state. */
export function mark_progress_interrupted(
  progress: BackupProgressReporter,
  interrupted: boolean,
): boolean {
  if (interrupted) progress.mark_all_pending_interrupted();
  return interrupted;
}
