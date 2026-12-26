import { mark_downloaded_from_internet } from '@wisecom/atlas-core/utils/zone-identifier';
import type { ManifestEntry } from '@wisecom/atlas-types';
import type { SaveResult } from '@wisecom/atlas-types';
import {
  create_save_archive,
  finalize_archive,
  type SaveArchive,
} from '@/services/save/save-zip-writer';
import {
  create_archive_write_tally,
  write_folders_to_archive,
  type ArchiveWritePass,
  type ArchiveWriteTally,
} from '@/services/save/archive-folder-writer';
import type { MailboxSaveRun } from '@/services/save/mailbox-save-run';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';

/** What a save returns before the service adds its snapshot id. */
type ArchiveWriteResult = Omit<SaveResult, 'snapshot_id'> & { processed: number };

/**
 * Processes all grouped entries into a zip archive, updating the dashboard.
 *
 * Each message is fully streamed to disk before the next one is fetched from
 * S3 (download → decrypt → verify → build EML → compress → flush). This
 * sequential-per-entry design keeps memory bounded to one message at a time,
 * which is critical for mailboxes that can reach hundreds of gigabytes.
 */
export async function save_entries_to_archive(
  run: MailboxSaveRun,
  groups: Map<string, ManifestEntry[]>,
  is_interrupted: () => boolean,
): Promise<ArchiveWriteResult> {
  const save_archive = create_save_archive(run.target, run.output_mode);
  const { abort } = save_archive;

  try {
    const tally = create_archive_write_tally();
    const pass = start_archive_write_pass(run, groups, is_interrupted, tally);

    await write_folders_to_archive(pass, save_archive, tally);

    announce_save_finalizing(run, tally.processed, pass.global_total);
    const run_interrupted = pass.is_interrupted();
    const total_bytes = await close_save_archive(run, save_archive, run_interrupted);

    log_save_summary(tally.saved, tally.attachments, tally.errors, total_bytes, pass.start);

    return build_archive_write_result(run, tally, total_bytes, run_interrupted);
  } catch (err) {
    // Anything between opening the archive and publishing it can throw. None of it may leave a
    // partial file behind (issue #307), and the progress stream still owes its subscriber one
    // terminal event: a destination that went away is now a routine way to get here (issue #344).
    emit_operation_progress(run.control, {
      operation: 'save',
      workload: 'outlook',
      phase: 'interrupted',
      processed: 0,
    });
    await abort();
    throw err;
  }
}

/**
 * Starts the pass every folder shares. Its interruption check latches: once the caller reports an
 * interrupt, the pass stays interrupted without asking again.
 */
function start_archive_write_pass(
  run: MailboxSaveRun,
  groups: Map<string, ManifestEntry[]>,
  is_interrupted: () => boolean,
  tally: ArchiveWriteTally,
): ArchiveWritePass {
  let interrupted = false;
  const should_interrupt = (): boolean => {
    interrupted ||= is_interrupted();
    return interrupted;
  };
  const start = Date.now();
  const global_total = [...groups.values()].reduce((s, g) => s + g.length, 0);
  return {
    run,
    groups,
    global_total,
    start,
    is_interrupted: should_interrupt,
    counters: { all_errors: tally.all_errors, integrity_failures: tally.integrity_failures },
  };
}

/** Shows the dashboard's finalizing state and announces the finalizing phase. */
function announce_save_finalizing(run: MailboxSaveRun, processed: number, total: number): void {
  run.dashboard.show_finalizing();
  emit_operation_progress(run.control, {
    operation: 'save',
    workload: 'outlook',
    phase: 'finalizing',
    processed,
    total,
  });
}

/**
 * Ends the archive and returns its size in bytes. An interrupted stream save is aborted at what it
 * has written; anything else is finalized and published.
 */
async function close_save_archive(
  run: MailboxSaveRun,
  save_archive: SaveArchive,
  run_interrupted: boolean,
): Promise<number> {
  const { archive, promise, publish, abort } = save_archive;
  let total_bytes: number;
  if (run_interrupted && typeof run.target !== 'string') {
    total_bytes = archive.pointer();
    await abort();
  } else {
    await finalize_archive(archive);
    total_bytes = await promise;
    // Only now does anything appear at the output path, so a failure above cannot leave a
    // truncated zip there and cannot destroy a file that was already sitting on it.
    await publish();
    if (run.output_path) await mark_downloaded_from_internet(run.output_path);
  }
  return total_bytes;
}

/** Builds the save's result from its tally and the archive's size. */
function build_archive_write_result(
  run: MailboxSaveRun,
  tally: ArchiveWriteTally,
  total_bytes: number,
  run_interrupted: boolean,
): ArchiveWriteResult {
  return {
    saved_count: tally.saved,
    attachment_count: tally.attachments,
    error_count: tally.errors,
    errors: tally.all_errors,
    output_path: run.output_path,
    total_bytes,
    integrity_failures: tally.integrity_failures,
    processed: tally.processed,
    interrupted: run_interrupted,
  };
}

function log_save_summary(
  saved: number,
  attachments: number,
  errors: number,
  total_bytes: number,
  start: number,
): void {
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  const size_mb = (total_bytes / (1024 * 1024)).toFixed(1);
  logger.info(
    `${saved} saved, ${attachments} attachments, ${errors} errors, ${size_mb} MB -- ${elapsed}s`,
  );
}
