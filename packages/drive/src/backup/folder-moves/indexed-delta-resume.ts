import { logger } from '@wisecom/atlas-core/utils/logger';
import { classify_saved_delta_link } from '@/graph/saved-delta-link';
import { has_folder_index, type DriveFolderIndex } from '@/backup/folder-moves/folder-index';

/**
 * The delta link a drive may resume from: the saved one, or undefined to list the drive in full.
 *
 * A cursor without a folder index for the drive, because an earlier Atlas saved it, cannot say
 * which files a renamed folder holds, and may already hold stale paths from an earlier rename. The
 * drive is therefore listed in full once, keeping its tracking, so no unchanged file is downloaded
 * again. A link the connector itself discards is passed on, because the connector then reports why.
 */
export function select_indexed_resume_link(
  tracking: { readonly folder_by_item_id?: DriveFolderIndex },
  drive_id: string,
  saved_link: string | undefined,
): string | undefined {
  if (saved_link === undefined || has_folder_index(tracking.folder_by_item_id ?? {}, drive_id)) {
    return saved_link;
  }
  if (classify_saved_delta_link(saved_link) !== 'current') return saved_link;
  logger.info(
    `Drive ${drive_id}: the saved cursor holds no folder index; listing the drive in full once. ` +
      'Unchanged files are not downloaded again',
  );
  return undefined;
}
