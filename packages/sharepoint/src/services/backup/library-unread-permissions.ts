import { record_permission_read_failure } from '@wisecom/atlas-drive/backup/metadata-capture/unread-permissions';
import type { DriveItemMetadataCapture } from '@wisecom/atlas-drive/backup/metadata-capture/item-metadata-capture';
import type { SharePointDeltaItem } from '@wisecom/atlas-types';
import type { LibraryProcessingState } from '@/services/backup/library-item-processor';

/**
 * Records on the ledger an item whose permissions could not be read, once the rest of it was
 * processed: content it stored is kept, and the next run re-reads the item and its permissions
 * (issue #856). It is not a failed item for notebook completeness, since its content came through.
 */
export function record_unread_permissions(
  library_state: LibraryProcessingState,
  item: SharePointDeltaItem,
  capture: DriveItemMetadataCapture,
): void {
  if (!capture.sharing.has_failed_read(item.item_id)) return;
  library_state.failed_items = record_permission_read_failure(
    library_state.failed_items,
    item.drive_id,
    item,
  );
}
