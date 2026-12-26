import {
  create_folder_locator,
  has_folder_index,
  merge_listed_folders,
  type DriveFolderIndex,
} from '@wisecom/atlas-drive/backup/folder-moves/folder-index';
import type {
  FolderMovePlan,
  RelocatedItem,
} from '@wisecom/atlas-drive/backup/folder-moves/folder-move-plan';
import type { OneDriveDeltaItem } from '@wisecom/atlas-types';
import type { DriveTrackingState } from '@/services/backup/delta-item-processor';
import {
  is_path_within_folder_scope,
  is_within_folder_scope,
} from '@/services/backup/folder-scope';

/** One drive's folder plan narrowed to a scope. */
export interface ScopedFolderPlan {
  /** What the run processes: the items inside the scope, and a deletion for each one that left. */
  readonly items: OneDriveDeltaItem[];
  readonly relocated: readonly RelocatedItem[];
  /** Items that exist outside the scope now, whose tracking the finished drive forgets. */
  readonly left_item_ids: readonly string[];
}

/** Whether any drive in the index has a folder at the scope's path. */
export function has_scope_folder(index: DriveFolderIndex, scope: string): boolean {
  const locate = create_folder_locator(index);
  return Object.keys(index).some((key) => locate(key)?.path === scope);
}

/** Whether the drive's folders are all known and the scope names none of any drive. */
export function is_scope_folder_missing(
  index: DriveFolderIndex,
  drive_id: string,
  scope: string,
): boolean {
  return has_folder_index(index, drive_id) && !has_scope_folder(index, scope);
}

/**
 * Whether an incremental delta brings a folder into the scope: one moved or renamed into it, one
 * that became the scoped folder, or one whose parent's new name completes the scope's path. Graph
 * returns such a folder without the items below it, so only a full listing names them.
 */
export function brings_folder_into_scope(
  index: DriveFolderIndex,
  drive_id: string,
  items: readonly OneDriveDeltaItem[],
  scope: string,
): boolean {
  if (!has_folder_index(index, drive_id)) return false;
  const next_index = merge_listed_folders(index, drive_id, items);
  const locate_before = create_folder_locator(index);
  const locate_now = create_folder_locator(next_index);
  return Object.keys(next_index).some((key) => {
    const now = locate_now(key);
    if (now?.drive_id !== drive_id || !is_path_within_folder_scope(now.path, scope)) return false;
    const before = locate_before(key);
    // A folder new to the drive comes with its files. One at the scope's own path can still take
    // the place of an earlier scoped folder, whose files the snapshot then has to give up.
    return before === undefined
      ? now.path === scope
      : !is_path_within_folder_scope(before.path, scope);
  });
}

/**
 * Narrows a drive's folder plan to the scope. An item that left the scope becomes a deletion at its
 * old path, as a full listing records it. When the scope names no folder any more its items are
 * left as recorded instead: a scoped folder that was renamed is no proof its files are gone.
 */
export function narrow_plan_to_scope(
  plan: FolderMovePlan<OneDriveDeltaItem>,
  drive_id: string,
  scope: string,
  tracking: DriveTrackingState,
): ScopedFolderPlan {
  const previous_paths = tracking.previous_path_by_file_id;
  const items = plan.items.filter((item) => is_within_folder_scope(item, scope, previous_paths));
  const relocated = plan.relocated.filter((moved) =>
    is_path_within_folder_scope(moved.parent_path, scope),
  );
  const holds_scope =
    has_folder_index(plan.next_index, drive_id) && has_scope_folder(plan.next_index, scope);
  if (!holds_scope) return { items, relocated, left_item_ids: [] };

  const left = find_departures(plan, drive_id, scope, tracking);
  return {
    items: [...items, ...left],
    relocated,
    left_item_ids: left.map((item) => item.item_id),
  };
}

/**
 * A deletion for each item that was recorded inside the scope and exists outside it now: the ones
 * the delta lists, and the ones below a folder that left.
 */
function find_departures(
  plan: FolderMovePlan<OneDriveDeltaItem>,
  drive_id: string,
  scope: string,
  tracking: DriveTrackingState,
): OneDriveDeltaItem[] {
  const listed = plan.items
    .filter((item) => !item.deleted)
    .map((item) => ({
      ...item,
      now: item.parent_path,
      before: tracking.previous_path_by_file_id[item.item_id],
    }));
  const listed_ids = new Set(listed.map((item) => item.item_id));
  const below_moved_folders = plan.relocated
    .filter(({ entry }) => !listed_ids.has(entry.file_id))
    .map(({ entry, parent_path }) => ({
      item_id: entry.file_id,
      drive_id,
      kind: entry.kind ?? ('file' as const),
      file_name: entry.file_name,
      now: parent_path,
      before: tracking.previous_path_by_file_id[entry.file_id] ?? entry.parent_path,
    }));
  const departures = new Map<string, OneDriveDeltaItem>();
  for (const { item_id, kind, file_name, before, now } of [...listed, ...below_moved_folders]) {
    if (before === undefined || !is_path_within_folder_scope(before, scope)) continue;
    if (is_path_within_folder_scope(now, scope)) continue;
    departures.set(item_id, {
      item_id,
      drive_id,
      kind,
      file_name: tracking.previous_name_by_file_id[item_id] ?? file_name,
      parent_path: before,
      size_bytes: 0,
      deleted: true,
    });
  }
  return [...departures.values()];
}

/**
 * Forgets items that left the scope, so one that comes back unchanged is recorded again instead of
 * being taken for a file the snapshot already holds.
 */
export function forget_left_items(
  tracking: DriveTrackingState,
  left_item_ids: readonly string[],
): void {
  for (const item_id of left_item_ids) {
    delete tracking.previous_path_by_file_id[item_id];
    delete tracking.previous_name_by_file_id[item_id];
    delete tracking.previous_etag_by_file_id[item_id];
  }
}
