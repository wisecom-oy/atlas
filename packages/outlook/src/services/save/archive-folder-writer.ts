import { read_decrypted_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import { UnreadableContentError, type ManifestEntry } from '@wisecom/atlas-types';
import type { ArchiveFolderSlot, EntryResult } from '@/services/save/save-entry-writer';
import { save_json_entry, save_mime_entry } from '@/services/save/save-entry-writer';
import { verify_checksum } from '@/services/save/save-integrity-validator';
import type { SaveArchive } from '@/services/save/save-zip-writer';
import type { MailboxSaveRun } from '@/services/save/mailbox-save-run';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { append_all } from '@wisecom/atlas-core/utils/append-all';

/** What the save has written across the folders it processed so far. */
export interface ArchiveWriteTally extends FolderEntryCounters {
  saved: number;
  attachments: number;
  errors: number;
  processed: number;
}

/** Starts an empty tally for one archive write. */
export function create_archive_write_tally(): ArchiveWriteTally {
  return {
    saved: 0,
    attachments: 0,
    errors: 0,
    processed: 0,
    all_errors: [],
    integrity_failures: [],
  };
}

/** Writes each folder's entries into the archive in turn, until the save is interrupted. */
export async function write_folders_to_archive(
  pass: ArchiveWritePass,
  save_archive: SaveArchive,
  tally: ArchiveWriteTally,
): Promise<void> {
  const { folder_map, dashboard } = pass.run;
  let folder_index = 0;
  for (const [fid, folder_items] of pass.groups) {
    if (pass.is_interrupted()) break;
    dashboard.mark_active(folder_index);

    const folder_name = folder_map.get(fid) ?? 'Unknown';
    const used_names = new Set<string>();

    const folder_result = await process_folder_entries(
      pass,
      { archive: save_archive, folder_name, used_names },
      folder_items,
      folder_index,
    );

    tally.errors += folder_result.error_count;
    if (!pass.is_interrupted()) {
      dashboard.mark_done(folder_index, folder_result.folder_saved, folder_result.folder_att);
    }

    tally.saved += folder_result.folder_saved;
    tally.attachments += folder_result.folder_att;
    tally.processed += folder_result.folder_processed;
    folder_index++;
  }
}

/** Where one archive write collects its per-message errors and integrity failures. */
export interface FolderEntryCounters {
  all_errors: string[];
  integrity_failures: string[];
}

/** What every folder of one archive write shares: the run, its totals, and where failures go. */
export interface ArchiveWritePass {
  readonly run: MailboxSaveRun;
  readonly groups: Map<string, ManifestEntry[]>;
  readonly global_total: number;
  readonly start: number;
  readonly is_interrupted: () => boolean;
  readonly counters: FolderEntryCounters;
}

/**
 * Processes all manifest entries in one folder, updating dashboard progress. A damaged message is
 * recorded and left out; any other error propagates, and the caller publishes no archive.
 */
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
      // Only damaged content is this message's own problem. Storage that stopped answering or
      // refused the read (issue #1209) and a destination that is gone (issue #344) would fail every
      // remaining message too, so they end the run.
      if (!(err instanceof UnreadableContentError)) throw err;
      counters.all_errors.push(`${entry.object_id}: ${err.message}`);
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

  const plaintext = await read_decrypted_content(ctx, entry.storage_key);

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

/** Counts the entries of the folders before `folder_index`, for run-wide progress. */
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
