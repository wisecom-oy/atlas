import type { DriveDeltaItem } from '@/drive-ports';
import type { VersionCaptureScope } from '@/versioning/version-capture-scope';
import {
  collect_run_versions,
  mark_capture_attempted,
  type RunVersionCollector,
} from '@/versioning/run-version-collector';
import { sync_file_versions, type VersionSyncOutcome } from '@/versioning/version-sync';

/**
 * Whether a file's history has to be captured now: its content was just stored, or an earlier
 * capture of it did not finish.
 *
 * Content that is already in storage does not mean the change was fully processed. A run that
 * stored the content and then stopped before the versions were captured (a failed drive, a failed
 * item, Ctrl+C) leaves the content behind, and the rerun finds it deduplicated (issue #858). The
 * pending record is what tells the two apart. A deduplicated file without one, the steady state of
 * a re-enumeration, costs no version request.
 */
export function owes_version_capture(
  versions: RunVersionCollector,
  file_id: string,
  content_deduplicated: boolean,
): boolean {
  return (
    !content_deduplicated ||
    versions.recapture_history === true ||
    versions.pending[file_id] !== undefined
  );
}

/**
 * Captures the file's historical versions when it owes them, and records the result in the run's
 * bookkeeping. Returns `undefined` when nothing was owed and Graph was not asked.
 *
 * The file is marked pending before the capture starts and cleared only when it finishes with no
 * failed version, so a capture that throws part way leaves the file owed for the next run. The
 * watermark keeps that repeat cheap: versions already captured are not downloaded again.
 */
export async function capture_owed_file_versions(
  scope: VersionCaptureScope,
  item: DriveDeltaItem,
  versions: RunVersionCollector,
  content_deduplicated: boolean,
): Promise<VersionSyncOutcome | undefined> {
  if (!owes_version_capture(versions, item.item_id, content_deduplicated)) return undefined;
  const pending = versions.pending[item.item_id];
  mark_capture_attempted(versions, item.item_id);
  // Recorded with its drive, so a run that delta does not present the file to can read it by id.
  // The file answered, so any "not found" streak of its own read ends here.
  versions.pending[item.item_id] = {
    drive_id: item.drive_id,
    ...(pending?.not_found && { not_found: pending.not_found }),
  };
  const outcome = await sync_file_versions(scope, item, {
    watermark: versions.watermarks[item.item_id],
    not_found: pending?.not_found,
  });
  collect_run_versions(versions, item, outcome);
  return outcome;
}
