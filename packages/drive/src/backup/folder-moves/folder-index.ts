import type { DriveFolderRecord } from '@wisecom/atlas-types';
import type { DriveDeltaItem } from '@/drive-ports';

/** The folders of every indexed drive by item id, each root by drive id, as the cursor stores them. */
export type DriveFolderIndex = Readonly<Record<string, DriveFolderRecord>>;

/** Where a folder is: the drive it belongs to and its full path in that drive. */
export interface FolderLocation {
  readonly drive_id: string;
  readonly path: string;
}

/** Answers a folder's location, or undefined when its chain of parents does not reach a root. */
export type FolderLocator = (folder_key: string) => FolderLocation | undefined;

/** Whether the index holds the drive's folders in full, which its root record says. */
export function has_folder_index(index: DriveFolderIndex, drive_id: string): boolean {
  return index[drive_id]?.root_id !== undefined;
}

/**
 * The key an item id has in the index: the drive id for the drive's root, else the id itself.
 * Every item id Graph answers has to pass through here, since roots of several drives share one.
 */
export function folder_key(index: DriveFolderIndex, drive_id: string, item_id: string): string {
  return index[drive_id]?.root_id === item_id ? drive_id : item_id;
}

/** Resolves folder locations by index key over one state of the index, each folder at most once. */
export function create_folder_locator(index: DriveFolderIndex): FolderLocator {
  const located = new Map<string, FolderLocation | undefined>();
  return (folder_key) => {
    const unlocated: string[] = [];
    let current: string | undefined = folder_key;
    while (current !== undefined && !located.has(current)) {
      // Provisional, so a cycle ends here as an unreachable root instead of looping.
      located.set(current, undefined);
      const record: DriveFolderRecord | undefined = index[current];
      if (record?.root_id !== undefined) {
        located.set(current, { drive_id: current, path: '/' });
        break;
      }
      unlocated.push(current);
      current = record?.parent_id;
    }
    let parent = current === undefined ? undefined : located.get(current);
    for (const key of unlocated.reverse()) {
      if (parent !== undefined) {
        const base = parent.path === '/' ? '' : parent.path;
        parent = { drive_id: parent.drive_id, path: `${base}/${index[key]!.name}` };
      }
      located.set(key, parent);
    }
    return located.get(folder_key);
  };
}

/** The index with one drive's folders replaced by what a full listing returned. */
export function rebuild_folder_index(
  index: DriveFolderIndex,
  drive_id: string,
  items: readonly DriveDeltaItem[],
): DriveFolderIndex {
  const locate = create_folder_locator(index);
  const other_drives = Object.entries(index).filter(([key]) => {
    const location = locate(key);
    return location !== undefined && location.drive_id !== drive_id;
  });
  return merge_listed_folders(Object.fromEntries(other_drives), drive_id, items);
}

/** The index without the drive's root record, which makes the next run list the drive in full. */
export function drop_folder_index(index: DriveFolderIndex, drive_id: string): DriveFolderIndex {
  const { [drive_id]: _root, ...rest } = index;
  return rest;
}

/**
 * The index with the folders of one drive's delta applied in order: Graph may list an item twice,
 * and the last one counts.
 */
export function merge_listed_folders(
  index: DriveFolderIndex,
  drive_id: string,
  items: readonly DriveDeltaItem[],
): DriveFolderIndex {
  const next: Record<string, DriveFolderRecord> = { ...index };
  // First, because the parents of the folders below it are keyed by what it says.
  const root = items.find((item) => item.is_root === true && !item.deleted);
  if (root !== undefined) next[drive_id] = { name: '', root_id: root.item_id };
  for (const item of items) {
    if (item.is_root === true) continue;
    if (item.deleted) delete next[item.item_id];
    else if (is_live_folder(item)) next[item.item_id] = folder_record(item, next, drive_id);
  }
  return next;
}

/** Whether the delta item is a folder that exists. */
export function is_live_folder(item: DriveDeltaItem): boolean {
  return item.kind === 'folder' && !item.deleted;
}

function folder_record(
  item: DriveDeltaItem,
  index: DriveFolderIndex,
  drive_id: string,
): DriveFolderRecord {
  return {
    name: item.file_name,
    ...(item.parent_id !== undefined && {
      parent_id: folder_key(index, drive_id, item.parent_id),
    }),
  };
}
