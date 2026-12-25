import type { FolderFailure, MailFolder, ManifestEntry } from '@wisecom/atlas-types';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { FolderSyncFailure } from '@/services/backup/failed-folder-result';
import type { FolderSyncResult } from '@/services/backup/folder-sync-executor';
import { sync_single_folder_with_progress } from '@/services/backup/folder-sync-attempt';
import { folder_error_line, to_folder_failure } from '@/services/backup/folder-failure-report';
import type { MailboxSyncRun } from '@/services/backup/mailbox-sync-run';

type FolderSyncOutcome = FolderSyncResult & FolderSyncFailure;

/** What a mailbox backup has gathered across the folders it synced so far. */
export interface MailboxSyncTally {
  readonly entries: ManifestEntry[];
  /** The delta link of each folder that finished in full, by folder id. */
  readonly new_delta_links: Record<string, string>;
  /** The synced folders, finished or not, whose read was to list everything they hold. */
  readonly folders_read_in_full: Set<string>;
  /** The synced folders whose read reached the end of the delta round. */
  readonly folders_listed_to_end: Set<string>;
  readonly removed_ids: string[];
  /** How many removals each synced folder reported, by folder id. */
  readonly removal_counts: Record<string, number>;
  processed: number;
  stored: number;
  deduplicated: number;
  attachments_stored: number;
  reactions_not_captured: number;
  readonly folder_errors: string[];
  readonly folder_failures: FolderFailure[];
  readonly warnings: string[];
}

/** Starts an empty tally whose errors begin with the selectors that matched no folder. */
export function create_mailbox_sync_tally(selector_errors: readonly string[]): MailboxSyncTally {
  return {
    entries: [],
    new_delta_links: {},
    folders_read_in_full: new Set(),
    folders_listed_to_end: new Set(),
    removed_ids: [],
    removal_counts: {},
    processed: 0,
    stored: 0,
    deduplicated: 0,
    attachments_stored: 0,
    reactions_not_captured: 0,
    // A selector that matched nothing leaves the run incomplete while others still matched.
    folder_errors: [...selector_errors],
    folder_failures: [],
    warnings: [],
  };
}

/**
 * Syncs each selected folder in turn into the tally, until the run is interrupted. A folder that
 * fails is recorded and the next one is synced.
 */
export async function sync_mailbox_folders(
  run: MailboxSyncRun,
  folders: readonly MailFolder[],
  tally: MailboxSyncTally,
): Promise<void> {
  for (let i = 0; i < folders.length; i++) {
    if (run.should_interrupt()) break;
    const folder = folders[i]!;
    run.progress.mark_active(i);

    const outcome = await sync_single_folder_with_progress(run, folder, i, tally.processed);

    if (outcome.error) {
      record_failed_folder(tally, folder, outcome);
      run.progress.mark_error(i, outcome.error);
      continue;
    }

    record_synced_folder(tally, folder, outcome);

    if (run.should_interrupt()) break;

    report_folder_done(run, tally.processed, i, outcome);
  }
}

/** Records a folder whose sync failed as one folder error line and one folder failure. */
function record_failed_folder(
  tally: MailboxSyncTally,
  folder: MailFolder,
  outcome: FolderSyncOutcome,
): void {
  tally.folder_errors.push(folder_error_line(folder.folder_path, outcome));
  tally.folder_failures.push(to_folder_failure(folder, outcome));
}

/** Adds a synced folder's errors, warnings, entries, removals, delta link and counts to the tally. */
function record_synced_folder(
  tally: MailboxSyncTally,
  folder: MailFolder,
  outcome: FolderSyncOutcome,
): void {
  // Per-message MIME and attachment failures, not folder failures: the folder's entries are
  // kept and the run reports itself incomplete rather than losing the folder (issue #366).
  // Permanent MIME losses are reported the same way but leave the folder complete (#812).
  append_all(
    tally.folder_errors,
    [...outcome.message_errors, ...outcome.message_losses].map(
      (line) => `${folder.folder_path}: ${line}`,
    ),
  );
  append_all(
    tally.warnings,
    outcome.warnings.map((line) => `${folder.folder_path}: ${line}`),
  );

  append_all(tally.entries, outcome.entries);
  append_all(tally.removed_ids, outcome.removed_ids);
  tally.removal_counts[folder.folder_id] = outcome.removed_ids.length;
  // Persist a folder's delta link only when every page and message was fully processed; an
  // interrupted or partly failed folder keeps its previous link and is re-enumerated next
  // run (issues #23, #614, #615).
  if (outcome.delta_link && outcome.complete) {
    tally.new_delta_links[folder.folder_id] = outcome.delta_link;
  }
  if (outcome.read_in_full) tally.folders_read_in_full.add(folder.folder_id);
  if (outcome.listed_to_end) tally.folders_listed_to_end.add(folder.folder_id);
  tally.stored += outcome.stored;
  tally.deduplicated += outcome.deduplicated;
  tally.attachments_stored += outcome.attachments_stored;
  tally.reactions_not_captured += outcome.reactions_not_captured;
  tally.processed += outcome.folder_processed;
}

/** Updates the run's rate and ETA and marks the folder's row done. */
function report_folder_done(
  run: MailboxSyncRun,
  processed: number,
  folder_index: number,
  outcome: FolderSyncOutcome,
): void {
  const rate = calc_rate(processed, Date.now() - run.sync_start);
  const eta = rate > 0 ? (run.global_total - processed) / rate : 0;
  run.progress.update_total(processed, run.global_total, rate, eta);
  run.progress.mark_done(
    folder_index,
    outcome.stored,
    outcome.deduplicated,
    outcome.attachments_stored,
  );
}
