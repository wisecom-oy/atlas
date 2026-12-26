import { logger } from '@wisecom/atlas-core/utils/logger';
import type { DriveDeltaItem, DriveManifestEntry } from '@/drive-ports';
import { relocation_label } from '@/backup/delta-scan/change-classifier';
import type { DriveFolderIndex } from '@/backup/folder-moves/folder-index';
import type { FolderMovePlan, RelocatedItem } from '@/backup/folder-moves/folder-move-plan';

/** The cursor maps settling a folder move updates. */
export interface SettledFolderTracking {
  readonly previous_path_by_file_id: Record<string, string>;
  readonly previous_name_by_file_id: Record<string, string>;
  folder_by_item_id?: DriveFolderIndex;
}

/**
 * Applies a drive's planned folder moves once every item of its listing was processed: an entry for
 * each relocated item that has none yet, its new path in the cursor, and the new folder index.
 *
 * The index advances only here, together with the delta link. A drive that stopped early keeps its
 * old index and link, so the replay sees the same folder change and relocates the same items.
 */
export function settle_folder_moves<TEntry extends DriveManifestEntry>(
  drive_id: string,
  plan: Pick<FolderMovePlan<DriveDeltaItem>, 'relocated' | 'next_index'>,
  tracking: SettledFolderTracking,
  entries: TEntry[],
): void {
  const written = new Set(entries.map((entry) => entry.file_id));
  const backup_at = new Date().toISOString();
  let moved = 0;
  for (const item of plan.relocated) {
    if (written.has(item.entry.file_id)) continue;
    track_relocated_item(item, tracking);
    const entry = build_relocated_entry<TEntry>(item, backup_at);
    if (entry === undefined) continue;
    entries.push(entry);
    moved++;
  }
  tracking.folder_by_item_id = plan.next_index;
  if (moved > 0) {
    logger.info(`Drive ${drive_id}: ${moved} unchanged item(s) moved along with their folder`);
  }
}

/** Updates the path of an item the cursor tracks; one it forgot stays forgotten. */
function track_relocated_item(item: RelocatedItem, tracking: SettledFolderTracking): void {
  const { file_id } = item.entry;
  if (tracking.previous_path_by_file_id[file_id] === undefined) return;
  tracking.previous_path_by_file_id[file_id] = item.parent_path;
  tracking.previous_name_by_file_id[file_id] = item.file_name;
}

/**
 * The newest entry at its new path, over the same content, permissions and colour. Undefined when
 * the entry is already there, as after a run whose cursor was not saved. `web_url` is left out: it
 * spells the old path, where another file may live by now.
 */
function build_relocated_entry<TEntry extends DriveManifestEntry>(
  item: RelocatedItem,
  backup_at: string,
): TEntry | undefined {
  const { web_url: _web_url, ...kept } = item.entry;
  const change_type = relocation_label(
    kept.parent_path !== item.parent_path,
    kept.file_name !== item.file_name,
  );
  if (change_type === undefined) return undefined;
  const { parent_path, file_name } = item;
  // The entry came from the provider's own snapshots, so the fields only it writes are carried over.
  return { ...kept, parent_path, file_name, backup_at, change_type } as unknown as TEntry;
}
