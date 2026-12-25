import type { DriveChangeType, DriveDeltaItem, DriveManifestEntry } from '@/drive-ports';
import { build_drive_item_entry } from '@/backup/snapshot-build/item-entries';
import {
  record_file_permission_digest,
  with_captured_permissions,
  type DriveSharingCapture,
  type PermissionDigestTracking,
  type PermissionObservation,
} from '@/backup/metadata-capture/sharing-capture';
import { is_reusable_content } from '@/backup/metadata-capture/sharing-only-change';
import { carry_forward_unread_permissions } from '@/backup/metadata-capture/unread-permissions';

/** The cursor maps a relocated file is compared with and recorded in. */
export interface RelocatedFileTracking extends PermissionDigestTracking {
  readonly previous_path_by_file_id: Record<string, string>;
  readonly previous_name_by_file_id: Record<string, string>;
  readonly previous_etag_by_file_id: Readonly<Record<string, string>>;
}

/** What the run made of a listed file: how it changed, and the permissions it observed. */
export interface ListedFileChange {
  readonly change_type: DriveChangeType | undefined;
  readonly observation: PermissionObservation;
}

const RELOCATIONS: ReadonlySet<DriveChangeType | undefined> = new Set<DriveChangeType>([
  'moved',
  'renamed',
  'moved_and_renamed',
]);

/**
 * The entry for a listed file whose path changed and whose eTag did not, over the content its
 * newest entry references, with its new path recorded in the cursor. Undefined when the content may
 * have changed or no earlier content is known, so the caller downloads the file.
 *
 * Moving or renaming a file changes its own eTag, while renaming or moving its folder does not. So
 * this is a file whose folder changed in a run that did not see it, found by a full listing.
 */
export async function relocate_unchanged_file(
  item: DriveDeltaItem,
  change: ListedFileChange,
  tracking: RelocatedFileTracking,
  sharing: DriveSharingCapture,
): Promise<DriveManifestEntry | undefined> {
  const { change_type, observation } = change;
  if (change_type === undefined || !RELOCATIONS.has(change_type)) return undefined;
  const same_content =
    item.etag !== undefined && item.etag === tracking.previous_etag_by_file_id[item.item_id];
  if (!same_content) return undefined;
  const previous = await sharing.find_previous_entry(item.item_id);
  if (!is_reusable_content(previous)) return undefined;

  const permissions = await carry_forward_unread_permissions(item.item_id, observation, sharing);
  tracking.previous_path_by_file_id[item.item_id] = item.parent_path;
  tracking.previous_name_by_file_id[item.item_id] = item.file_name;
  record_file_permission_digest(tracking, item.item_id, permissions);
  return with_captured_permissions(
    {
      ...build_drive_item_entry(item, change_type, {}),
      size_bytes: previous.size_bytes,
      storage_key: previous.storage_key,
      ...(previous.checksum !== undefined && { checksum: previous.checksum }),
    },
    permissions,
  );
}
