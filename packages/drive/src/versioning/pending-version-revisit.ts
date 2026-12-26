import { logger } from '@wisecom/atlas-core/utils/logger';
import type { DriveDeltaItem } from '@/drive-ports';
import type { VersionCaptureScope } from '@/versioning/version-capture-scope';
import type { RunVersionCollector } from '@/versioning/run-version-collector';
import type { VersionSyncResult } from '@/versioning/version-sync';
import { capture_owed_file_versions } from '@/versioning/owed-version-capture';
import {
  must_stop_revisit,
  read_pending_file,
  record_pending_file_not_found,
  type PendingFileReader,
} from '@/versioning/pending-file-read';

/** One drive's pending files to revisit after its delta pass, and how to read them. */
export interface PendingVersionRevisit {
  /** Where the versions are read from and stored. */
  readonly scope: VersionCaptureScope;
  readonly drive_id: string;
  readonly versions: RunVersionCollector;
  readonly fetch_item: PendingFileReader;
  /** False for a file the run must leave alone, such as one outside OneDrive's `--folder`. */
  readonly in_scope?: ((item: DriveDeltaItem) => boolean) | undefined;
  readonly should_interrupt?: (() => boolean) | undefined;
}

/** What a revisit captured and failed, and whether the run stopped it part way. */
export interface PendingRevisitOutcome {
  readonly totals: VersionSyncResult;
  readonly interrupted: boolean;
}

/**
 * The drive's pending files whose capture this run has not attempted yet. A record from before
 * #1071 names no drive and is listed for every drive until a read finds it.
 */
export function list_unattempted_pending_files(
  versions: RunVersionCollector,
  drive_id: string,
): string[] {
  const attempted = versions.attempted;
  return Object.entries(versions.pending)
    .filter(([file_id]) => !attempted?.has(file_id))
    .filter(([, record]) => (record.drive_id ?? drive_id) === drive_id)
    .map(([file_id]) => file_id);
}

/**
 * Captures the versions still owed by pending files that delta and the failed-item ledger did not
 * present this run (issue #1071). Delta never presents an unchanged file again, so without this a
 * failed version waited for the file's next edit while every run reported healthy.
 *
 * Each file is read by id and its owed versions captured as the delta pass would. A failure counts
 * as a failed version, so the run stays partial until the version is captured or confirmed gone. A
 * drive with no pending file costs no Graph request.
 */
export async function revisit_pending_versions(
  revisit: PendingVersionRevisit,
): Promise<PendingRevisitOutcome> {
  const totals = empty_totals();
  const file_ids = list_unattempted_pending_files(revisit.versions, revisit.drive_id);
  if (file_ids.length > 0) {
    logger.info(`Revisiting ${file_ids.length} file(s) with uncaptured versions`);
  }
  for (const file_id of file_ids) {
    if (revisit.should_interrupt?.() === true) return { totals, interrupted: true };
    try {
      add_totals(totals, await revisit_pending_file(revisit, file_id));
    } catch (err) {
      // A cancelled run is not a failed version, and keeps the file owed (issue #344).
      if (revisit.scope.abort_signal?.aborted === true) return { totals, interrupted: true };
      if (must_stop_revisit(err)) throw err;
      count_failed_revisit(totals, file_id, err);
    }
  }
  return { totals, interrupted: false };
}

/**
 * Reads one pending file by id and captures what it owes. Returns the capture's counts, one failed
 * version when the file could not be read, or `undefined` when there was nothing to count.
 */
async function revisit_pending_file(
  revisit: PendingVersionRevisit,
  file_id: string,
): Promise<VersionSyncResult | undefined> {
  const knows_drive = revisit.versions.pending[file_id]?.drive_id !== undefined;
  const read = await read_pending_file(
    revisit.fetch_item,
    file_id,
    knows_drive,
    revisit.scope.abort_signal,
  );
  if (read.kind === 'failed') {
    const failure = `File ${file_id} with uncaptured versions could not be read: ${read.reason}`;
    logger.warn(failure);
    return { ...failed_once(), named_failures: [failure] };
  }
  if (read.kind === 'not_found') {
    if (!knows_drive) return undefined;
    return record_pending_file_not_found(revisit.versions, file_id) ? failed_once() : undefined;
  }
  if (revisit.in_scope?.(read.item) === false) return undefined;
  return await capture_owed_file_versions(revisit.scope, read.item, revisit.versions, true);
}

/** Counts a capture that threw for a reason of the file's own as one failed version. */
function count_failed_revisit(totals: VersionSyncResult, file_id: string, err: unknown): void {
  const reason = err instanceof Error ? err.message : String(err);
  const failure = `Versions of file ${file_id} could not be captured: ${reason}`;
  logger.warn(failure);
  add_totals(totals, { ...failed_once(), named_failures: [failure] });
}

function empty_totals(): VersionSyncResult {
  return {
    new_versions_stored: 0,
    versions_deduplicated: 0,
    versions_unavailable: 0,
    versions_failed: 0,
  };
}

function failed_once(): VersionSyncResult {
  return { ...empty_totals(), versions_failed: 1 };
}

function add_totals(totals: VersionSyncResult, result: VersionSyncResult | undefined): void {
  if (result === undefined) return;
  totals.new_versions_stored += result.new_versions_stored;
  totals.versions_deduplicated += result.versions_deduplicated;
  totals.versions_unavailable += result.versions_unavailable;
  totals.versions_failed += result.versions_failed;
  if (result.named_failures) {
    totals.named_failures = [...(totals.named_failures ?? []), ...result.named_failures];
  }
}
