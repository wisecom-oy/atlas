import type { PendingVersionCapture } from '@wisecom/atlas-types';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { DriveDeltaItem, DriveFileVersionRecord, DriveVersionWatermark } from '@/drive-ports';
import type { VersionSyncOutcome } from '@/versioning/version-sync';

/**
 * Per-run version bookkeeping shared by every delta item of a backup. `watermarks` is carried in
 * and out through the delta cursor, so version dedup costs no index reads at all; `rows`
 * accumulates what this run captured for its single index object (issue #161).
 */
export interface RunVersionCollector {
  watermarks: Record<string, DriveVersionWatermark | string>;
  /** Files whose version capture has not finished, carried through the delta cursor (issue #858). */
  pending: Record<string, PendingVersionCapture>;
  rows: Map<string, DriveFileVersionRecord[]>;
  /**
   * Files whose owed versions this run already tried to capture. A pending file outside this set
   * was not presented by delta or the failed-item ledger, so the run reads it by id (issue #1071).
   * Created on the first capture.
   */
  attempted?: Set<string>;
  /** Capture every presented file's versions, also when its content deduplicates (issue #1154). */
  recapture_history?: boolean;
}

/** The ids that place a file: which drive it lives in, and its id there. */
export type DriveFileRef = Pick<DriveDeltaItem, 'item_id' | 'drive_id'>;

/**
 * Records what one file's sync captured: the index rows for this run, the advanced watermark, and
 * whether the file still owes versions. Writing the watermark back immediately also means a file
 * that appears twice in one delta cycle is not downloaded twice.
 *
 * A file with a failed version stays pending, so the next run that sees it lists its versions again
 * even when the file's content deduplicates.
 */
export function collect_run_versions(
  versions: RunVersionCollector,
  file: DriveFileRef,
  outcome: VersionSyncOutcome,
): void {
  const file_id = file.item_id;
  if (outcome.records.length > 0) {
    const rows = versions.rows.get(file_id);
    if (rows) append_all(rows, outcome.records);
    else versions.rows.set(file_id, [...outcome.records]);
  }
  if (outcome.next_watermark !== undefined) {
    versions.watermarks[file_id] = outcome.next_watermark;
  }
  if (outcome.versions_failed === 0) {
    delete versions.pending[file_id];
  } else {
    versions.pending[file_id] = {
      drive_id: file.drive_id,
      ...(outcome.not_found && { not_found: outcome.not_found }),
    };
  }
}

/** Marks the file as one whose capture this run started, so the pending revisit skips it. */
export function mark_capture_attempted(versions: RunVersionCollector, file_id: string): void {
  versions.attempted ??= new Set<string>();
  versions.attempted.add(file_id);
}

/** Drops a deleted file's unfinished capture: Graph has no history left to read for it. */
export function forget_pending_versions(versions: RunVersionCollector, file_id: string): void {
  delete versions.pending[file_id];
}
