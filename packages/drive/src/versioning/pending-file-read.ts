import { AuthError } from '@wisecom/atlas-types';
import { is_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  describe_not_found_streak,
  extend_not_found_streak,
  is_not_found_confirmed,
} from '@wisecom/atlas-core/services/shared/backup-item-tracking/not-found-streak';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { DriveDeltaItem } from '@/drive-ports';
import { is_storage_failure } from '@/backup/error-classification/storage-failure';
import {
  forget_pending_versions,
  type RunVersionCollector,
} from '@/versioning/run-version-collector';

/** Reads one file of the drive being revisited by id; `undefined` when Graph answers "not found". */
export type PendingFileReader = (item_id: string) => Promise<DriveDeltaItem | undefined>;

/** What reading a pending file by id came to. */
export type PendingFileRead =
  | { readonly kind: 'found'; readonly item: DriveDeltaItem }
  /** Graph answered "not found", or a record from before #1071 is not in this drive. */
  | { readonly kind: 'not_found' }
  /** The read failed for a reason that says nothing about whether the file exists. */
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * A failure that is not the pending file's own and must end the revisit: a revoked grant, a Graph
 * outage (issue #881), the run being cancelled (issue #344), or the backup's own storage failing
 * (issue #917). The delta pass and the failed-item retry let the same failures through.
 */
export function must_stop_revisit(err: unknown, abort_signal?: AbortSignal): boolean {
  return (
    abort_signal?.aborted === true ||
    err instanceof AuthError ||
    is_graph_outage(err) ||
    is_active_run_cancelled() ||
    is_storage_failure(err)
  );
}

/**
 * Reads a pending file by id. A record written before #1071 does not name its drive, so the run
 * looks for it in every drive it scans: there an answer other than the file is no verdict at all.
 */
export async function read_pending_file(
  fetch_item: PendingFileReader,
  file_id: string,
  knows_drive: boolean,
  abort_signal?: AbortSignal,
): Promise<PendingFileRead> {
  try {
    const item = await fetch_item(file_id);
    if (item !== undefined && !item.deleted) return { kind: 'found', item };
    return { kind: 'not_found' };
  } catch (err) {
    if (must_stop_revisit(err, abort_signal)) throw err;
    if (!knows_drive) return { kind: 'not_found' };
    return { kind: 'failed', reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Applies a "not found" answer to a pending file's read. A `404` is not proof the file was
 * deleted (issue #850), and a deletion delta reports clears the record on its own, so the record is
 * dropped only once the answer has repeated across enough runs and time. Returns whether the file
 * still owes its versions.
 */
export function record_pending_file_not_found(
  versions: RunVersionCollector,
  file_id: string,
  now: Date = new Date(),
): boolean {
  const record = versions.pending[file_id];
  if (record === undefined) return false;
  const streak = extend_not_found_streak(record.item_not_found, now);
  if (is_not_found_confirmed(streak, now)) {
    logger.info(
      `File ${file_id} with uncaptured versions answered "not found" on ${streak.reads} runs ` +
        `since ${streak.since}; treating it as deleted`,
    );
    forget_pending_versions(versions, file_id);
    return false;
  }
  logger.warn(
    `File ${file_id} with uncaptured versions answered "not found"; keeping its versions owed ` +
      `(${describe_not_found_streak(streak, 'deleted')})`,
  );
  versions.pending[file_id] = { ...record, item_not_found: streak };
  return true;
}
