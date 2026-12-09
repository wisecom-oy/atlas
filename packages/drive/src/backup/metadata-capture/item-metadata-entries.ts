import type { DrivePermission } from '@wisecom/atlas-types';
import type { DriveChangeType, DriveDeltaItem, DriveManifestEntry } from '@/drive-ports';
import { build_drive_item_entry } from '@/backup/snapshot-build/item-entries';
import {
  folder_entry_fields,
  type FolderMetadata,
} from '@/backup/metadata-capture/folder-metadata';

/** A folder's entry, carrying the folder's own metadata. */
export function build_folder_entry(
  item: DriveDeltaItem,
  change_type: DriveChangeType,
  metadata: FolderMetadata,
): DriveManifestEntry {
  return {
    ...build_drive_item_entry(item, change_type, {}),
    size_bytes: 0,
    kind: 'folder',
    ...folder_entry_fields(metadata),
  };
}

/** Retires a folder entry whose folder was deleted, so restore stops reapplying its metadata. */
export function build_folder_tombstone(item: DriveDeltaItem): DriveManifestEntry {
  return { ...build_drive_item_entry(item, 'deleted', {}), size_bytes: 0, kind: 'folder' };
}

/**
 * The entry for a file whose sharing changed while its content did not. It reuses the blob the
 * earlier entry stored (same key, checksum and size) and takes everything else from the item as it
 * is now, so restore, save and verify read it exactly like a content entry.
 */
export function build_permissions_changed_entry(
  item: DriveDeltaItem,
  previous: DriveManifestEntry,
  permissions: readonly DrivePermission[],
): DriveManifestEntry {
  return {
    ...build_drive_item_entry(item, 'permissions_changed', {}),
    size_bytes: previous.size_bytes,
    ...(previous.storage_key !== undefined && { storage_key: previous.storage_key }),
    ...(previous.checksum !== undefined && { checksum: previous.checksum }),
    ...(permissions.length > 0 && { permissions }),
  };
}
