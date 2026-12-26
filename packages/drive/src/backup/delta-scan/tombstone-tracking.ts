import {
  forget_folder_metadata,
  type FolderMetadataTracking,
} from '@/backup/metadata-capture/folder-metadata-observation';

/** The cursor maps a recorded deletion clears. */
export interface TombstoneTracking extends FolderMetadataTracking {
  previous_path_by_file_id: Record<string, string>;
  previous_name_by_file_id: Record<string, string>;
  previous_etag_by_file_id: Record<string, string>;
}

/**
 * The eTag tracked for an item whose newest entry is a tombstone. Graph never sends an empty eTag,
 * and an item tracked with one and nothing else reads as not known, also in releases before #1162.
 */
const TOMBSTONED_ETAG = '';

/** Whether the item's deletion is already recorded and the item was not stored again since. */
export function is_tombstone_recorded(
  item_id: string,
  previous_etag_by_file_id: Readonly<Record<string, string>>,
): boolean {
  return previous_etag_by_file_id[item_id] === TOMBSTONED_ETAG;
}

/**
 * Replaces what the cursor tracks for each tombstoned item with the mark that its deletion is
 * recorded. An item that returns, for example from the recycle bin with an unchanged eTag, is then
 * recorded as new instead of read as unchanged (issue #1162).
 */
export function track_tombstones(
  tracking: TombstoneTracking,
  tombstones: Iterable<{ readonly file_id: string }>,
): void {
  for (const { file_id } of tombstones) {
    delete tracking.previous_path_by_file_id[file_id];
    delete tracking.previous_name_by_file_id[file_id];
    tracking.previous_etag_by_file_id[file_id] = TOMBSTONED_ETAG;
    forget_folder_metadata(tracking, file_id);
  }
}
