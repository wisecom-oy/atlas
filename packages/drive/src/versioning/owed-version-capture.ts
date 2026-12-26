import type { DriveDeltaItem } from '@/drive-ports';
import type { VersionCaptureScope } from '@/versioning/version-capture-scope';
import {
  are_versions_read,
  collect_run_versions,
  mark_capture_attempted,
  type DriveFileState,
  type RunVersionCollector,
} from '@/versioning/run-version-collector';
import { sync_file_versions, type VersionSyncOutcome } from '@/versioning/version-sync';

/**
 * Whether a file's history has to be captured now: its content was just stored, an earlier capture
 * of it did not finish, or no run recorded reading its versions at its current eTag.
 *
 * Content that is already in storage does not mean the change was fully processed. A run that
 * stored the content and then stopped before the versions were captured (a failed drive, a failed
 * item, Ctrl+C) leaves the content behind, and the rerun finds it deduplicated (issue #858). The
 * pending record tells the two apart, but a killed process saves no cursor and so leaves none
 * (issue #1158). The eTag the versions were last read at covers that case: it is missing, or older
 * than the file. A deduplicated file whose versions were read at its current eTag, the steady state
 * of a re-enumeration, costs no version request.
 */
export function owes_version_capture(
  versions: RunVersionCollector,
  file: DriveFileState,
  content_deduplicated: boolean,
): boolean {
  if (!content_deduplicated || versions.recapture_history === true) return true;
  return versions.pending[file.item_id] !== undefined || !are_versions_read(versions, file);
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
  if (!owes_version_capture(versions, item, content_deduplicated)) return undefined;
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
