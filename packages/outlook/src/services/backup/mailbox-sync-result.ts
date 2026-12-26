import type {
  Manifest,
  RetentionExtensionReport,
  Snapshot,
  SyncResult,
} from '@wisecom/atlas-types';
import type { MailboxSyncPlan } from '@/services/backup/mailbox-sync-plan';
import type { MailboxSyncTally } from '@/services/backup/mailbox-folder-sync-loop';

/** What a finished run committed, and whether it ended interrupted. */
export interface MailboxSyncCommit {
  readonly manifest: Manifest;
  /** The snapshot to report: the one written, or the head a quiet run left in place. */
  readonly snapshot: Snapshot;
  readonly interrupted: boolean;
  readonly retention_extension: RetentionExtensionReport | undefined;
}

/** Builds the result of a mailbox backup that committed its manifest and delta cursor. */
export function build_mailbox_sync_result(
  plan: MailboxSyncPlan,
  tally: MailboxSyncTally,
  commit: MailboxSyncCommit,
): SyncResult {
  const { manifest, interrupted, retention_extension } = commit;
  const { folders, excluded: excluded_folders } = plan.folder_selection;
  const unreadable_keys = plan.unreadable_keys;
  return {
    snapshot: commit.snapshot,
    manifest,
    mode: plan.resume.mode,
    interrupted,
    snapshot_stored: true,
    ...(retention_extension && { retention_extension }),
    summary: {
      stored: tally.stored,
      deduplicated: tally.deduplicated,
      attachments_stored: tally.attachments_stored,
      processed: tally.processed,
      folder_errors: tally.folder_errors,
      folder_failures: tally.folder_failures,
      warnings: tally.warnings,
      interrupted,
      completed_folder_count: Object.keys(tally.new_delta_links).length,
      total_folder_count: folders.length,
      elapsed_ms: Date.now() - plan.sync_start,
      excluded_folders,
      reactions_not_captured: tally.reactions_not_captured,
      ...(unreadable_keys.length > 0 ? { unreadable_keys } : {}),
    },
  };
}
