import {
  read_stored_item,
  read_stored_json_object,
} from '@wisecom/atlas-core/services/shared/stored-objects/stored-item-read';
import {
  NotFoundError,
  type ContactManifestEntry,
  type ContactsSnapshotManifest,
  type ContactsStoredContact,
  type ContactsStoredPhoto,
  type GraphContactPayload,
  type TenantContext,
} from '@wisecom/atlas-types';

const PHOTO_TYPES: readonly { readonly media_type: string; readonly magic: readonly number[] }[] = [
  { media_type: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  { media_type: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { media_type: 'image/gif', magic: [0x47, 0x49, 0x46, 0x38] },
];

/** The snapshot's entry for a contact, or `NotFoundError` when the snapshot does not hold it. */
export function find_contact_entry(
  manifest: ContactsSnapshotManifest,
  contact_id: string,
): ContactManifestEntry {
  const entry = manifest.entries.find((candidate) => candidate.contact_id === contact_id);
  if (entry === undefined) {
    throw new NotFoundError(
      `Contact ${contact_id} not found in contacts snapshot ${manifest.snapshot_id}`,
    );
  }
  return entry;
}

/** Reads one contact's stored JSON and describes where it sits in the snapshot. */
export async function read_stored_contact(
  ctx: TenantContext,
  manifest: ContactsSnapshotManifest,
  entry: ContactManifestEntry,
): Promise<ContactsStoredContact> {
  const contact = await read_stored_json_object(ctx, entry.storage_key, entry.checksum);
  const folder = manifest.folders.find((candidate) => candidate.folder_id === entry.folder_id);
  return {
    snapshot_id: manifest.snapshot_id,
    contact_id: entry.contact_id,
    folder_id: entry.folder_id,
    folder_path: folder?.path ?? [],
    display_name: entry.display_name,
    has_photo: entry.photo_storage_key !== undefined,
    contact: contact as GraphContactPayload,
  };
}

/** Reads one contact's stored photo, or `NotFoundError` when the snapshot holds none for it. */
export async function read_stored_photo(
  ctx: TenantContext,
  manifest: ContactsSnapshotManifest,
  entry: ContactManifestEntry,
): Promise<ContactsStoredPhoto> {
  if (entry.photo_storage_key === undefined) {
    throw new NotFoundError(
      `Contact ${entry.contact_id} has no photo in contacts snapshot ${manifest.snapshot_id}`,
    );
  }
  const content = await read_stored_item(ctx, entry.photo_storage_key, entry.photo_checksum ?? '');
  return {
    snapshot_id: manifest.snapshot_id,
    contact_id: entry.contact_id,
    content_type: photo_media_type(content),
    content,
  };
}

/** The image type of a photo judged by its leading bytes; Graph stores none with it. */
function photo_media_type(bytes: Buffer): string | undefined {
  return PHOTO_TYPES.find(({ magic }) => magic.every((byte, index) => bytes[index] === byte))
    ?.media_type;
}
