import type { OperationControlOptions, OperationProgressEvent } from '@wisecom/atlas-types';
import {
  append_archive_entry,
  create_file_archive,
  finalize_file_archive,
  type ArchiveTarget,
  type FileArchive,
} from '@/services/shared/save-archive/file-save-zip-writer';
import { emit_operation_progress } from '@/services/shared/run-lifecycle/operation-progress';
import { mark_downloaded_from_internet } from '@/utils/zone-identifier';

/** Writes one entry of the archive by its path. */
export type ArchiveEntrySink = (path: string, content: Buffer) => Promise<void>;

/** How far a save got: the items visited, and whether it stopped before the last one. */
export interface ItemSaveVisit {
  readonly processed: number;
  readonly interrupted: boolean;
}

export interface ItemSaveArchiveOutcome extends ItemSaveVisit {
  readonly total_bytes: number;
}

/** One save that exports a snapshot item by item into a single zip archive. */
export interface ItemSaveArchiveRun<TItem> {
  readonly workload: OperationProgressEvent['workload'];
  readonly target: ArchiveTarget;
  /** The path the archive is published to; empty for a stream target. */
  readonly output_path: string;
  /** POSIX mode of the published file; owner-only when absent. */
  readonly output_mode?: number | undefined;
  readonly control: OperationControlOptions;
  readonly items: readonly TItem[];
  /** Names an item in progress events. */
  readonly describe: (item: TItem) => string;
  /**
   * Writes one item's entries. A problem with the item alone is the callee's to record; a throw
   * means the run cannot go on (storage or the archive destination failed) and aborts it.
   */
  readonly export_item: (item: TItem, write: ArchiveEntrySink) => Promise<void>;
  /** Writes the entries that describe the whole archive, after the last item visited. */
  readonly write_index: (write: ArchiveEntrySink, visit: ItemSaveVisit) => Promise<void>;
}

/**
 * Writes the archive item by item, then its index entries, and publishes it.
 *
 * A stopped run keeps the established save behaviour: a path target is published holding the items
 * written so far, and the index written last says the archive is incomplete; a stream target is
 * aborted, so its consumer sees a failed transfer rather than a short archive. A throw from an item
 * aborts either kind of target and leaves nothing at the output path.
 */
export async function write_item_save_archive<TItem>(
  run: ItemSaveArchiveRun<TItem>,
): Promise<ItemSaveArchiveOutcome> {
  const file_archive = create_file_archive(run.target, { file_mode: run.output_mode });
  const write: ArchiveEntrySink = (path, content) =>
    append_archive_entry(file_archive, path, content);
  try {
    const processed = await export_items(run, write);
    // Only items left unvisited make the archive partial; a late Ctrl+C after the last one does not.
    const interrupted = processed < run.items.length;
    emit_progress(run, 'finalizing', processed);
    await run.write_index(write, { processed, interrupted });
    const total_bytes = await settle_archive(run, file_archive, interrupted);
    emit_progress(run, interrupted ? 'interrupted' : 'completed', processed);
    return { processed, interrupted, total_bytes };
  } catch (err) {
    emit_progress(run, 'interrupted', 0);
    await file_archive.abort();
    throw err;
  }
}

/** Exports items until the run is interrupted; returns how many were visited. */
async function export_items<TItem>(
  run: ItemSaveArchiveRun<TItem>,
  write: ArchiveEntrySink,
): Promise<number> {
  let processed = 0;
  emit_progress(run, 'processing', processed);
  for (const item of run.items) {
    if (run.control.should_interrupt?.() === true) break;
    await run.export_item(item, write);
    processed++;
    emit_progress(run, 'processing', processed, run.describe(item));
  }
  return processed;
}

/** Publishes the finished archive, or aborts an interrupted stream; returns the bytes produced. */
async function settle_archive<TItem>(
  run: ItemSaveArchiveRun<TItem>,
  file_archive: FileArchive,
  interrupted: boolean,
): Promise<number> {
  const { archive, promise, publish, abort } = file_archive;
  if (interrupted && typeof run.target !== 'string') {
    const produced = archive.pointer();
    await abort();
    return produced;
  }
  await finalize_file_archive(archive);
  const total_bytes = await promise;
  // Nothing appears at the output path until the archive is complete (see create_file_archive).
  await publish();
  // Only a path target has a local file to mark.
  if (run.output_path !== '') await mark_downloaded_from_internet(run.output_path);
  return total_bytes;
}

function emit_progress<TItem>(
  run: ItemSaveArchiveRun<TItem>,
  phase: OperationProgressEvent['phase'],
  processed: number,
  current?: string,
): void {
  emit_operation_progress(run.control, {
    operation: 'save',
    workload: run.workload,
    phase,
    processed,
    total: run.items.length,
    ...(current === undefined ? {} : { current }),
  });
}
