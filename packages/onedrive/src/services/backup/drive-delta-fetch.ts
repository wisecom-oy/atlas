import type { OneDriveDeltaItem, OneDriveDeltaResult, OneDriveDrive } from '@wisecom/atlas-types';
import { assert_delta_listing_complete } from '@wisecom/atlas-drive/backup/delta-scan/delta-listing-end';
import { lists_whole_drive } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import {
  plan_folder_moves,
  type FolderMovePlan,
} from '@wisecom/atlas-drive/backup/folder-moves/folder-move-plan';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import { scoped_delta } from '@/services/backup/folder-scope';

/** One drive's delta narrowed to the run's scope, and what its folder changes mean. */
export interface ScopedDriveDelta {
  readonly delta: OneDriveDeltaResult;
  /** Worked out from the whole delta, since a folder outside the scope can hold the scope. */
  readonly folder_moves: FolderMovePlan<OneDriveDeltaItem>;
}

/**
 * Fetches one drive's delta from `prev_delta`, or in full when it is undefined, refuses a listing
 * that ended early, resolves the items' paths, and narrows the result to the run's folder scope.
 */
export async function fetch_scoped_drive_delta(
  run: DriveBackupRun,
  drive: OneDriveDrive,
  index: number,
  prev_delta: string | undefined,
): Promise<ScopedDriveDelta> {
  run.progress?.update_paging(index, 0, 0, 0);
  // Scoping filters the delta result rather than the query, because Graph's driveItem delta is
  // drive-wide. Enumeration still pages the whole drive; nothing outside the scope is
  // downloaded, hashed, version-synced or written, which is where the time goes.
  const fetched = await run.connector.fetch_delta(
    { tenant_id: run.tenant_id, owner_id: run.owner_id, drive_id: drive.drive_id },
    prev_delta,
  );
  assert_delta_listing_complete(fetched, `drive ${drive.drive_id}`);
  const folder_moves = await plan_folder_moves(
    {
      drive_id: drive.drive_id,
      items: fetched.items,
      enumerated: lists_whole_drive(fetched, prev_delta),
    },
    run.tracking_state,
    run.capture.load_previous_entries,
  );
  const delta = scoped_delta(
    { ...fetched, items: folder_moves.items },
    run.folder_scope,
    run.tracking_state.previous_path_by_file_id,
  );
  return { delta, folder_moves };
}
