import type { DriveDeltaItem, DriveManifestEntry } from '@/drive-ports';
import type { PreviousEntriesLoader } from '@/backup/metadata-capture/previous-entry-lookup';
import {
  create_folder_locator,
  drop_folder_index,
  folder_key,
  has_folder_index,
  is_live_folder,
  merge_listed_folders,
  rebuild_folder_index,
  type DriveFolderIndex,
  type FolderLocation,
  type FolderLocator,
} from '@/backup/folder-moves/folder-index';

/** The cursor maps a folder move is worked out from. */
export interface FolderMoveTracking {
  readonly previous_path_by_file_id: Readonly<Record<string, string>>;
  readonly folder_by_item_id?: DriveFolderIndex;
}

/** One drive's listing, and how it was read. */
export interface DriveListing<TItem extends DriveDeltaItem> {
  readonly drive_id: string;
  readonly items: readonly TItem[];
  /** The listing names everything that exists in the drive, not only what changed. */
  readonly enumerated: boolean;
}

/** An item to write a new entry for, over the content its newest entry already references. */
export interface RelocatedItem {
  readonly entry: DriveManifestEntry;
  readonly parent_path: string;
  readonly file_name: string;
}

/** What a drive's folder changes mean for its items. Nothing is applied until it is settled. */
export interface FolderMovePlan<TItem extends DriveDeltaItem> {
  /** The listing's items, with the path of each live one resolved from its parent's id. */
  readonly items: TItem[];
  readonly relocated: readonly RelocatedItem[];
  /** The folder index to save once the drive is finished. */
  readonly next_index: DriveFolderIndex;
}

/**
 * Works out which backed-up items a drive's folder renames and moves gave a new path.
 *
 * Graph returns a renamed or moved folder without the items below it, so their entries would keep
 * the old path until each of them changed (issue #1160). The cursor's folder index says where every
 * folder was and the listing says where it is now. The difference, matched against the path each
 * file was recorded at, names the files to re-path.
 *
 * The earlier snapshots are read only when an indexed folder changed its path. If they cannot be
 * read, nothing is relocated and the drive loses its index, so the next run lists the drive in full
 * and backs each stale file up again at its current path.
 */
export async function plan_folder_moves<TItem extends DriveDeltaItem>(
  listing: DriveListing<TItem>,
  tracking: FolderMoveTracking,
  load_previous_entries: PreviousEntriesLoader,
): Promise<FolderMovePlan<TItem>> {
  const { drive_id, enumerated } = listing;
  const index = tracking.folder_by_item_id ?? {};
  if (!enumerated && !has_folder_index(index, drive_id)) {
    return { items: [...listing.items], relocated: [], next_index: index };
  }
  const next_index = enumerated
    ? rebuild_folder_index(index, drive_id, listing.items)
    : merge_listed_folders(index, drive_id, listing.items);
  const locate = create_folder_locator(next_index);
  const locate_item = (item_id: string): FolderLocation | undefined =>
    locate(folder_key(next_index, drive_id, item_id));
  const items = listing.items.map((item) => with_resolved_path(item, locate_item));
  // A full listing returns every item itself, at its current path.
  if (enumerated) return { items, relocated: [], next_index };

  const incomplete = { items, relocated: [], next_index: drop_folder_index(next_index, drive_id) };
  if (!names_only_located_folders(items, next_index, locate)) return incomplete;
  const moved_paths = find_moved_paths({ before: index, now: next_index }, items, locate);
  if (moved_paths.size === 0) return { items, relocated: [], next_index };
  const previous = await load_previous_entries();
  if (previous === undefined) return incomplete;
  const relocated = select_relocated({ drive_id, items }, moved_paths, previous, tracking);
  return { items, relocated, next_index };
}

/** The item at its parent's current path, or as Graph sent it when the parent is not indexed. */
function with_resolved_path<TItem extends DriveDeltaItem>(
  item: TItem,
  locate: FolderLocator,
): TItem {
  if (item.deleted || item.parent_id === undefined) return item;
  const parent_path = locate(item.parent_id)?.path;
  return parent_path === undefined || parent_path === item.parent_path
    ? item
    : { ...item, parent_path };
}

/** False when a listed folder's parents are not indexed, which proves the index incomplete. */
function names_only_located_folders(
  items: readonly DriveDeltaItem[],
  index: DriveFolderIndex,
  locate: FolderLocator,
): boolean {
  return items.every(
    (item) =>
      !is_live_folder(item) ||
      index[item.item_id] === undefined ||
      locate(item.item_id) !== undefined,
  );
}

/**
 * Old path to new path of every folder that has a new one, those below a renamed folder included.
 * The old paths were all true at one moment, so each of them names one folder.
 */
function find_moved_paths(
  index: { readonly before: DriveFolderIndex; readonly now: DriveFolderIndex },
  items: readonly DriveDeltaItem[],
  locate_now: FolderLocator,
): Map<string, string> {
  const moved = new Map<string, string>();
  if (!items.some((item) => changes_indexed_folder(item, index))) return moved;
  const locate_before = create_folder_locator(index.before);
  for (const key of Object.keys(index.before)) {
    const before = locate_before(key);
    const now = locate_now(key);
    if (before !== undefined && now !== undefined && before.path !== now.path) {
      moved.set(before.path, now.path);
    }
  }
  return moved;
}

/** Whether the item renames or moves a folder the earlier index held. */
function changes_indexed_folder(
  item: DriveDeltaItem,
  index: { readonly before: DriveFolderIndex; readonly now: DriveFolderIndex },
): boolean {
  const before = index.before[item.item_id];
  const now = index.now[item.item_id];
  if (before === undefined || now === undefined) return false;
  return before.name !== now.name || before.parent_id !== now.parent_id;
}

/**
 * The live entries of the drive whose path changed. The old path comes from the cursor, which was
 * saved together with the folder index; the entry's own path serves items the cursor does not
 * track. An item the listing names is judged by the listing: a deleted one is left to its
 * tombstone, and a live file is relocated only as a fallback, for when its content cannot be stored.
 */
function select_relocated(
  listing: { readonly drive_id: string; readonly items: readonly DriveDeltaItem[] },
  moved_paths: ReadonlyMap<string, string>,
  previous: ReadonlyMap<string, DriveManifestEntry>,
  tracking: FolderMoveTracking,
): RelocatedItem[] {
  const listed = new Map(listing.items.map((item) => [item.item_id, item]));
  const relocated: RelocatedItem[] = [];
  for (const entry of previous.values()) {
    if (entry.drive_id !== listing.drive_id || entry.change_type === 'deleted') continue;
    const item = listed.get(entry.file_id);
    if (item !== undefined && (item.deleted || item.kind !== 'file')) continue;
    const recorded_path = tracking.previous_path_by_file_id[entry.file_id] ?? entry.parent_path;
    const parent_path = item?.parent_path ?? moved_paths.get(recorded_path);
    if (parent_path === undefined) continue;
    relocated.push({ entry, parent_path, file_name: item?.file_name ?? entry.file_name });
  }
  return relocated;
}
