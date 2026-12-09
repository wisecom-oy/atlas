import type { OneDriveDeltaResult, OneDriveDrive } from '@wisecom/atlas-types';
import { assert_delta_listing_complete } from '@wisecom/atlas-drive/backup/delta-scan/delta-listing-end';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import { scoped_delta } from '@/services/backup/folder-scope';

/**
 * Fetches one drive's delta from `prev_delta`, or in full when it is undefined, refuses a listing
 * that ended early, and narrows the result to the run's folder scope.
 */
export async function fetch_scoped_drive_delta(
  run: DriveBackupRun,
  drive: OneDriveDrive,
  index: number,
  prev_delta: string | undefined,
): Promise<OneDriveDeltaResult> {
  run.progress?.update_paging(index, 0, 0, 0);
  // Scoping filters the delta result rather than the query, because Graph's driveItem delta is
  // drive-wide. Enumeration still pages the whole drive; nothing outside the scope is
  // downloaded, hashed, version-synced or written, which is where the time goes.
  const fetched = await run.connector.fetch_delta(
    { tenant_id: run.tenant_id, owner_id: run.owner_id, drive_id: drive.drive_id },
    prev_delta,
  );
  assert_delta_listing_complete(fetched, `drive ${drive.drive_id}`);
  return scoped_delta(fetched, run.folder_scope, run.tracking_state.previous_path_by_file_id);
}
