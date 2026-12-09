import type { DriveChangeType, DriveDeltaItem, DriveManifestEntry } from '@/drive-ports';

/** The descriptive item fields an entry carries when the delta item has them. */
type CapturedItemFields = Pick<
  DriveManifestEntry,
  'web_url' | 'last_modified_at' | 'etag' | 'file_system_info' | 'created_by' | 'last_modified_by'
>;

/** The blob a stored entry points at. */
interface StoredContent {
  readonly storage_key: string;
  readonly checksum: string;
}

/** Copies the descriptive fields the delta item carries, leaving out the ones it does not. */
function captured_item_fields(item: DriveDeltaItem): CapturedItemFields {
  return {
    ...(item.web_url !== undefined && { web_url: item.web_url }),
    ...(item.last_modified_at !== undefined && { last_modified_at: item.last_modified_at }),
    ...(item.etag !== undefined && { etag: item.etag }),
    ...(item.file_system_info !== undefined && { file_system_info: item.file_system_info }),
    ...(item.created_by !== undefined && { created_by: item.created_by }),
    ...(item.last_modified_by !== undefined && { last_modified_by: item.last_modified_by }),
  };
}

/** Lays out an entry's fields in stored key order, with the content reference when it has one. */
function lay_out_entry<TPlacement extends object>(
  item: DriveDeltaItem,
  change_type: DriveChangeType,
  placement: TPlacement,
  content: StoredContent | Record<string, never>,
): DriveManifestEntry & TPlacement {
  return {
    file_id: item.item_id,
    drive_id: item.drive_id,
    ...placement,
    file_name: item.file_name,
    parent_path: item.parent_path,
    size_bytes: item.size_bytes,
    ...content,
    backup_at: new Date().toISOString(),
    change_type,
    ...captured_item_fields(item),
  };
}

/**
 * Builds an entry that records the item without content: a deletion, or the base a folder entry
 * builds on. `placement` holds the fields a provider records after `drive_id`: none on OneDrive,
 * `{ library_name }` on SharePoint.
 */
export function build_drive_item_entry<TPlacement extends object>(
  item: DriveDeltaItem,
  change_type: DriveChangeType,
  placement: TPlacement,
): DriveManifestEntry & TPlacement {
  return lay_out_entry(item, change_type, placement, {});
}

/** Builds an entry for an item whose content the run stored, placed as in {@link build_drive_item_entry}. */
export function build_drive_stored_entry<TPlacement extends object>(
  item: DriveDeltaItem,
  storage_key: string,
  checksum: string,
  change_type: DriveChangeType,
  placement: TPlacement,
): DriveManifestEntry & TPlacement {
  return lay_out_entry(item, change_type, placement, { storage_key, checksum });
}
