import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import type {
  OneDriveDeltaItem,
  OneDriveDeltaResult,
  OneDriveDrive,
  OneDriveFileVersionRecord,
  OneDriveManifestEntry,
} from '@wisecom/atlas-types';
import type { FailedItemLedger } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import type { PackageReport } from '@wisecom/atlas-drive/backup/run-outcome/package-item-reporter';
import {
  clear_file_tracking_on_reset,
  process_delta_item,
  type DeltaItemOutcome,
} from '@/services/backup/delta-item-processor';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import {
  apply_item_outcome,
  record_failed_or_cancelled_drive,
  record_item_outcome_failure,
  record_unread_item_permissions,
} from '@/services/backup/drive-item-outcome';
import { item_failure_outcome } from '@/services/backup/item-failure-outcome';
import { resolve_retry_items } from '@/services/backup/failed-item-retry';
import { finish_drive_pending_versions } from '@/services/backup/pending-version-revisit';
import { forget_left_items } from '@/services/backup/folder-scope-crossing';
import { fetch_scoped_drive_delta } from '@/services/backup/drive-delta-fetch';
import {
  make_item_processed_callback,
  report_drive_success,
  type ScanProgressTotals,
} from '@/services/backup/scan-progress';
import {
  accumulate_package_report,
  summarize_processed_package_items,
  type PackageReportTotals,
} from '@/services/backup/package-report';
import {
  completed_recrawl,
  type DriveRecrawl,
} from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { select_indexed_resume_link } from '@wisecom/atlas-drive/backup/folder-moves/indexed-delta-resume';
import { settle_folder_moves } from '@wisecom/atlas-drive/backup/folder-moves/folder-move-settlement';
import {
  accumulate_drive_result,
  create_scan_accumulators,
} from '@/services/backup/drive-result-accumulator';

export interface SingleDriveResult {
  entries: OneDriveManifestEntry[];
  files_stored: number;
  files_deduplicated: number;
  deleted_items: number;
  delta_link?: string;
  /** Ledger after this drive: new failures recorded, recovered items cleared. */
  failed_items: FailedItemLedger;
  /** Reason per item that failed this run. */
  errors: string[];
  package_report: PackageReport;
  interrupted: boolean;
}

export interface DriveScanAccumulators {
  entries: OneDriveManifestEntry[];
  files_stored: number;
  files_deduplicated: number;
  deleted_items: number;
  /** Items still not backed up, carried into the saved cursor and reported. */
  failed_items: FailedItemLedger;
  /** Drive-level failures. Per-item failures live in `failed_items` instead. */
  errors: string[];
  drives_scanned: number;
  items_processed: number;
  /** Files walked this run, stored or failed; folders, the drive root, and deletions are excluded. */
  files_processed: number;
  interrupted: boolean;
  package_report: PackageReportTotals;
  /** Version rows captured during this run, per file id; written as one index object at finalize time. */
  version_rows: Map<string, OneDriveFileVersionRecord[]>;
  /** Drives whose full enumeration finished this run, for the re-crawl tombstones (issue #435). */
  recrawls: DriveRecrawl[];
}

/**
 * Fetches delta changes across all drives and accumulates manifest entries.
 *
 * Nothing is committed here. The delta links ride in `delta_link_by_drive` until the caller has
 * written the snapshot manifest, because a cursor saved first would point past content no snapshot
 * references, and the next run would see no work to redo (issue #339).
 */
export async function scan_all_drives(
  run: DriveBackupRun,
  drives: OneDriveDrive[],
): Promise<DriveScanAccumulators> {
  const { tracking_state, progress, control } = run;
  // No index read here: version dedup rides on the delta cursor watermarks the
  // caller already loaded (issue #161).
  const accumulators = create_scan_accumulators(run);
  const totals: ScanProgressTotals = { processed: 0, total: 0, started_at: Date.now() };
  const scan: DriveScanState = { run, accumulators, totals };

  for (const [index, drive] of drives.entries()) {
    if (control.should_interrupt?.() === true) {
      accumulators.interrupted = true;
      progress?.mark_all_pending_interrupted();
      break;
    }
    // A drive that throws loses its entries and keeps its old delta link, so the replay must
    // see its items as unrecorded. Tracking written before the throw would make the replay skip
    // them for good (issue #433).
    const tracking_before = structuredClone(tracking_state);
    try {
      const drive_interrupted = await scan_single_drive(scan, drive, index);
      if (drive_interrupted || control.should_interrupt?.() === true) {
        accumulators.interrupted = true;
        progress?.mark_all_pending_interrupted();
        break;
      }
    } catch (err) {
      throw_if_storage_full(err);
      Object.assign(tracking_state, tracking_before);
      record_failed_or_cancelled_drive(err, drive, index, accumulators, progress, control);
    }
  }

  return accumulators;
}

/** The run and the state every drive of one scan adds to. */
interface DriveScanState {
  readonly run: DriveBackupRun;
  readonly accumulators: DriveScanAccumulators;
  readonly totals: ScanProgressTotals;
}

/**
 * Fetches and processes one drive, folds its outcome into the scan, and reports it on the progress
 * display unless it was cut short. Returns whether the drive was interrupted.
 */
async function scan_single_drive(
  scan: DriveScanState,
  drive: OneDriveDrive,
  index: number,
): Promise<boolean> {
  const { run, accumulators, totals } = scan;
  const { progress } = run;
  const saved_link = run.force_full
    ? undefined
    : run.previous_cursor?.delta_link_by_drive[drive.drive_id];
  const prev_delta = select_indexed_resume_link(run.tracking_state, drive.drive_id, saved_link);
  const fetched = await fetch_scoped_drive_delta(run, drive, index, prev_delta);
  const { delta, folder_moves } = fetched;
  progress?.set_row_total?.(index, delta.items.length);
  totals.total += delta.items.length;
  progress?.mark_active(index);

  const versions_before = run.version_stats.total_versions_stored;
  const on_item_processed = make_item_processed_callback(run, accumulators, totals, index);
  const drive_result = await process_single_drive(
    run,
    drive,
    delta,
    accumulators.failed_items,
    on_item_processed,
  );
  if (!drive_result.interrupted) {
    settle_folder_moves(drive.drive_id, folder_moves, run.tracking_state, drive_result.entries);
    forget_left_items(run.tracking_state, fetched.left_item_ids);
  }

  // Notebook accounting stands apart from the entry bookkeeping: a drive
  // whose items failed is exactly the one whose notebooks came through
  // incomplete, so it is folded in for every drive, failed or not.
  accumulate_package_report(accumulators.package_report, drive_result.package_report);
  accumulate_drive_result(
    accumulators,
    run.delta_link_by_drive,
    drive,
    drive_result,
    completed_recrawl(
      drive.drive_id,
      { ...delta, items: fetched.existing_items },
      prev_delta,
      drive_result.interrupted,
    ),
  );
  accumulators.drives_scanned++;

  if (!drive_result.interrupted) {
    report_drive_success(
      progress,
      index,
      delta.items.length === 0 && prev_delta !== undefined && drive_result.entries.length === 0,
      drive_result,
      run.version_stats.total_versions_stored - versions_before,
    );
  }
  return drive_result.interrupted;
}

/**
 * Processes delta changes for a single OneDrive drive.
 *
 * Outstanding failures are re-fetched and processed first, then the new delta
 * batch, then the pending files with uncaptured versions neither of them
 * presented. A failing item never costs the run its successful entries or its
 * delta link -- it is recorded in the returned ledger and retried on the next run.
 */
export async function process_single_drive(
  run: DriveBackupRun,
  drive: OneDriveDrive,
  delta: OneDriveDeltaResult,
  failed_items: FailedItemLedger,
  on_item_processed?: (item: OneDriveDeltaItem) => void,
): Promise<SingleDriveResult> {
  const { tracking_state: state, control, capture } = run;
  const delta_item_ids = new Set(delta.items.map((item) => item.item_id));
  if (delta.reset_detected) {
    clear_file_tracking_on_reset(state, delta_item_ids);
  }

  const retry = await resolve_retry_items(run, drive.drive_id, failed_items, delta_item_ids);
  // Ids that failed in THIS run drive notebook completeness; the ledger also
  // carries older failures, which say nothing about this batch.
  const failed_item_ids = new Set<string>();
  const processed_delta_item_ids = new Set<string>();

  const queue: Array<{ item: OneDriveDeltaItem; from_delta: boolean }> = [
    ...retry.items.map((item) => ({ item, from_delta: false })),
    ...delta.items.map((item) => ({ item, from_delta: true })),
  ];
  // `$batch` reads of 20 shared items or folders, ahead of the loop that would read them one by one.
  await capture.prefetch(
    drive.drive_id,
    queue.map(({ item }) => item),
    state,
  );

  const result: SingleDriveResult = {
    entries: [],
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    delta_link: delta.delta_link,
    failed_items: retry.ledger,
    interrupted: retry.interrupted,
    errors: [],
    // Replaced once every item in this batch has been processed.
    package_report: { notebooks_detected: 0, section_files_backed_up: 0, warnings: [] },
  };

  for (const { item, from_delta } of queue) {
    if (result.interrupted || control.should_interrupt?.() === true) {
      result.interrupted = true;
      delete result.delta_link;
      break;
    }
    let outcome: DeltaItemOutcome;
    try {
      outcome = await process_delta_item(run, item);
    } catch (err) {
      throw_if_storage_full(err);
      // A cancelled transfer is the run stopping, not the item failing. Recording it would spend
      // one of the item's five ledger attempts and eventually skip the file for good (issue #344).
      if (control.abort_signal?.aborted === true) {
        result.interrupted = true;
        delete result.delta_link;
        break;
      }
      outcome = await item_failure_outcome(err);
    }
    // Progress rows were sized from the delta batch; retried items are extra.
    if (from_delta) on_item_processed?.(item);
    if (from_delta) processed_delta_item_ids.add(item.item_id);

    if (outcome.error) {
      record_item_outcome_failure(result, failed_item_ids, drive.drive_id, item, outcome);
      continue;
    }

    apply_item_outcome(result, item, outcome);
    record_unread_item_permissions(result, drive.drive_id, item, capture);
  }

  // Delta never presents an unchanged file again, so a failed version would wait for its next edit.
  await finish_drive_pending_versions(run, drive.drive_id, result);

  result.package_report = summarize_processed_package_items(
    delta.items,
    failed_item_ids,
    processed_delta_item_ids,
    result.interrupted,
  );
  return result;
}
