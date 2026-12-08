import { ArchiveDestinationError } from '@wisecom/atlas-core/services/shared/file-save-zip-writer';
import { mark_downloaded_from_internet } from '@wisecom/atlas-core/utils/zone-identifier';
import type { ManifestEntry } from '@wisecom/atlas-types';
import type { SaveResult } from '@wisecom/atlas-types';
import type { ArchiveFolderSlot, EntryResult } from '@/services/save/save-entry-writer';
import { save_json_entry, save_mime_entry } from '@/services/save/save-entry-writer';
import { verify_checksum } from '@/services/save/save-integrity-validator';
import { create_save_archive, finalize_archive } from '@/services/save/save-zip-writer';
import type { MailboxSaveRun } from '@/services/save/mailbox-save-run';
import { calc_rate } from '@wisecom/atlas-core/services/shared/progress-rate';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/operation-progress';
import { append_all } from '@wisecom/atlas-core/utils/append-all';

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
): Promise<Omit<SaveResult, 'snapshot_id'> & { processed: number }> {
  const { target, output_path, folder_map, dashboard, control } = run;
  const save_archive = create_save_archive(target);
  const { archive, promise, publish, abort } = save_archive;

  try {
    let global_saved = 0;
    let global_att = 0;
    let global_errors = 0;
    let global_processed = 0;
    const all_errors: string[] = [];
    const integrity_failures: string[] = [];
    let interrupted = false;
    const should_interrupt = (): boolean => {
      interrupted ||= is_interrupted();
      return interrupted;
    };
    const start = Date.now();
    const global_total = [...groups.values()].reduce((s, g) => s + g.length, 0);
    const pass: ArchiveWritePass = {
      run,
      groups,
      global_total,
      start,
      is_interrupted: should_interrupt,
      counters: { all_errors, integrity_failures },
    };

    let folder_index = 0;
    for (const [fid, folder_items] of groups) {
      if (should_interrupt()) break;
      dashboard.mark_active(folder_index);

      const folder_name = folder_map.get(fid) ?? 'Unknown';
      const used_names = new Set<string>();

      const folder_result = await process_folder_entries(
        pass,
        { archive: save_archive, folder_name, used_names },
        folder_items,
        folder_index,
      );

      global_errors += folder_result.error_count;
      if (!should_interrupt()) {
        dashboard.mark_done(folder_index, folder_result.folder_saved, folder_result.folder_att);
      }

      global_saved += folder_result.folder_saved;
      global_att += folder_result.folder_att;
      global_processed += folder_result.folder_processed;
      folder_index++;
    }

    dashboard.show_finalizing();
    emit_operation_progress(control, {
      operation: 'save',
      workload: 'outlook',
      phase: 'finalizing',
      processed: global_processed,
      total: global_total,
    });
    const run_interrupted = should_interrupt();
    let total_bytes: number;
    if (run_interrupted && typeof target !== 'string') {
      total_bytes = archive.pointer();
      await abort();
    } else {
      await finalize_archive(archive);
      total_bytes = await promise;
      // Only now does anything appear at the output path, so a failure above cannot leave a
      // truncated zip there and cannot destroy a file that was already sitting on it.
      await publish();
      if (output_path) await mark_downloaded_from_internet(output_path);
    }

    log_save_summary(global_saved, global_att, global_errors, total_bytes, start);

    return {
      saved_count: global_saved,
      attachment_count: global_att,
      error_count: global_errors,
      errors: all_errors,
      output_path,
      total_bytes,
      integrity_failures,
      processed: global_processed,
      interrupted: run_interrupted,
    };
  } catch (err) {
    // Anything between opening the archive and publishing it can throw. None of it may leave a
    // partial file behind (issue #307), and the progress stream still owes its subscriber one
    // terminal event: a destination that went away is now a routine way to get here (issue #344).
    emit_operation_progress(control, {
      operation: 'save',
      workload: 'outlook',
      phase: 'interrupted',
      processed: 0,
    });
    await abort();
    throw err;
  }
}

interface FolderEntryCounters {
  all_errors: string[];
  integrity_failures: string[];
}

/** What every folder of one archive write shares: the run, its totals, and where failures go. */
interface ArchiveWritePass {
  readonly run: MailboxSaveRun;
  readonly groups: Map<string, ManifestEntry[]>;
  readonly global_total: number;
  readonly start: number;
  readonly is_interrupted: () => boolean;
  readonly counters: FolderEntryCounters;
}

/** Processes all manifest entries in one folder, updating dashboard progress. */
async function process_folder_entries(
  pass: ArchiveWritePass,
  slot: ArchiveFolderSlot,
  folder_items: ManifestEntry[],
  folder_index: number,
): Promise<{
  folder_saved: number;
  folder_att: number;
  error_count: number;
  folder_processed: number;
}> {
  let folder_saved = 0;
  let folder_processed = 0;
  let folder_att = 0;
  let integrity_ok = 0;
  let integrity_fail = 0;
  let error_count = 0;
  const { run, counters, global_total } = pass;

  for (const entry of folder_items) {
    if (pass.is_interrupted()) break;

    try {
      const result = await process_single_entry(run, entry, slot);

      folder_saved++;
      folder_att += result.attachment_count;
      integrity_ok += result.integrity_ok;
      integrity_fail += result.integrity_fail;
      append_all(counters.integrity_failures, result.integrity_failures);
    } catch (err) {
      // A destination that is gone fails the run rather than every remaining message one at a
      // time: each would be downloaded and decrypted only to be dropped (issue #344).
      if (err instanceof ArchiveDestinationError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      counters.all_errors.push(`${entry.object_id}: ${msg}`);
      error_count++;
    }

    folder_processed++;
    const gp = count_processed_before(pass.groups, folder_index) + folder_processed;
    const rate = calc_rate(gp, Date.now() - pass.start);
    const eta = rate > 0 ? (global_total - gp) / rate : 0;

    run.dashboard.update_active(folder_index, {
      transferred: folder_saved,
      attachments: folder_att,
      integrity_ok,
      integrity_fail,
      rate,
      eta_seconds: eta,
    });
    run.dashboard.update_total(gp, global_total, rate, eta);
    emit_operation_progress(run.control, {
      operation: 'save',
      workload: 'outlook',
      phase: 'processing',
      processed: gp,
      total: global_total,
      current: entry.subject ?? entry.object_id,
      rate,
    });
  }

  return { folder_saved, folder_processed, folder_att, error_count };
}

/** Decrypts one manifest entry, verifies it, and writes its .eml into the archive. */
async function process_single_entry(
  run: MailboxSaveRun,
  entry: ManifestEntry,
  slot: ArchiveFolderSlot,
): Promise<EntryResult> {
  const { ctx, skip_integrity } = run;
  const result: EntryResult = {
    attachment_count: 0,
    integrity_ok: 0,
    integrity_fail: 0,
    integrity_failures: [],
  };

  const ciphertext = await ctx.storage.get(entry.storage_key);
  const plaintext = ctx.decrypt(ciphertext, entry.storage_key);

  if (!skip_integrity && entry.checksum) {
    if (!verify_checksum(plaintext, entry.checksum)) {
      result.integrity_fail++;
      result.integrity_failures.push(`message:${entry.object_id}`);
      logger.warn(`Integrity check failed for message ${entry.object_id}`);
    } else {
      result.integrity_ok++;
    }
  }

  if (entry.payload_format === 'mime') {
    await save_mime_entry(entry, plaintext, slot);
  } else {
    await save_json_entry(ctx, entry, plaintext, skip_integrity, slot, result);
  }

  return result;
}

function count_processed_before(
  groups: Map<string, ManifestEntry[]>,
  folder_index: number,
): number {
  let count = 0;
  let i = 0;
  for (const [, items] of groups) {
    if (i >= folder_index) break;
    count += items.length;
    i++;
  }
  return count;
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
