import type { OneDriveDeltaItem, OneDriveDeltaResult, OneDriveDrive } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { assert_delta_listing_complete } from '@wisecom/atlas-drive/backup/delta-scan/delta-listing-end';
import { lists_whole_drive } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import {
  plan_folder_moves,
  type FolderMovePlan,
} from '@wisecom/atlas-drive/backup/folder-moves/folder-move-plan';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';
import {
  brings_folder_into_scope,
  is_scope_folder_missing,
  narrow_plan_to_scope,
} from '@/services/backup/folder-scope-crossing';

/** One drive's delta narrowed to the run's scope, and what its folder changes mean. */
export interface ScopedDriveDelta {
  readonly delta: OneDriveDeltaResult;
  readonly folder_moves: Pick<FolderMovePlan<OneDriveDeltaItem>, 'relocated' | 'next_index'>;
  /** Items the delta takes out of the scope, to forget once the drive is finished. */
  readonly left_item_ids: readonly string[];
  /**
   * The items a full listing proves to exist for the snapshot: those of the scope, or those of the
   * whole drive when the scope names no folder.
   */
  readonly existing_items: readonly OneDriveDeltaItem[];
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
  const { drive_id } = drive;
  const fetched = await fetch_delta_covering_scope(run, drive_id, prev_delta);
  // Planned over the whole delta, since a folder outside the scope can hold the scope.
  const plan = await plan_folder_moves(
    { drive_id, items: fetched.items, enumerated: lists_whole_drive(fetched, prev_delta) },
    run.tracking_state,
    run.capture.load_previous_entries,
  );
  const scope = run.folder_scope;
  if (scope === undefined) {
    const { items } = plan;
    const delta = { ...fetched, items };
    return { delta, folder_moves: plan, left_item_ids: [], existing_items: items };
  }
  const scoped = narrow_plan_to_scope(plan, drive_id, scope, run.tracking_state);
  return {
    delta: { ...fetched, items: scoped.items },
    folder_moves: { relocated: scoped.relocated, next_index: plan.next_index },
    left_item_ids: scoped.left_item_ids,
    existing_items: is_scope_folder_missing(plan.next_index, drive_id, scope)
      ? plan.items
      : scoped.items,
  };
}

/**
 * The drive's delta, or a full listing in its place when the delta brings a folder into the scope
 * without naming the files below it. Tracking stays valid, so files already backed up are not
 * downloaded again.
 */
async function fetch_delta_covering_scope(
  run: DriveBackupRun,
  drive_id: string,
  prev_delta: string | undefined,
): Promise<OneDriveDeltaResult> {
  const { folder_scope } = run;
  const fetched = await fetch_complete_delta(run, drive_id, prev_delta);
  if (folder_scope === undefined || lists_whole_drive(fetched, prev_delta)) return fetched;
  const index = run.tracking_state.folder_by_item_id ?? {};
  if (!brings_folder_into_scope(index, drive_id, fetched.items, folder_scope)) return fetched;
  logger.info(
    `Drive ${drive_id}: a folder was moved or renamed into the folder scope; listing the drive in ` +
      'full to find the files in it',
  );
  return { ...(await fetch_complete_delta(run, drive_id, undefined)), full_enumeration: true };
}

/** Reads the drive's delta to its end; a listing that stopped early throws. */
async function fetch_complete_delta(
  run: DriveBackupRun,
  drive_id: string,
  prev_delta: string | undefined,
): Promise<OneDriveDeltaResult> {
  const { connector, tenant_id, owner_id } = run;
  const fetched = await connector.fetch_delta({ tenant_id, owner_id, drive_id }, prev_delta);
  assert_delta_listing_complete(fetched, `drive ${drive_id}`);
  return fetched;
}
