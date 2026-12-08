import { readable_archive_name } from '@wisecom/atlas-core/services/shared/save-archive/archive-entry-name';
import type { ItemSaveVisit } from '@wisecom/atlas-core/services/shared/save-archive/item-save-archive';
import type {
  ContactFolderRecord,
  ContactManifestEntry,
  ContactsSnapshotManifest,
} from '@wisecom/atlas-types';

/** Version of the `contacts.json` layout, raised when a reader would have to change. */
export const CONTACTS_SAVE_FORMAT_VERSION = 1;

/** The archive files one contact was written to. `photo` is absent when it has none or it failed. */
export interface SavedContact {
  readonly entry: ContactManifestEntry;
  readonly vcard: string;
  readonly json: string;
  readonly photo?: string | undefined;
}

/** A stored object the archive lacks: the contact itself, or only its photo. */
export interface LeftOutContactObject {
  readonly entry: ContactManifestEntry;
  readonly object: 'contact' | 'photo';
  readonly reason: string;
}

/** The archive folder of one contact folder: `folders/<path>-<digest>`. */
export function folder_directory(
  folder: ContactFolderRecord | undefined,
  folder_id: string,
): string {
  const name =
    folder === undefined || folder.path.length === 0 ? folder?.display_name : folder.path.join(' ');
  return `folders/${readable_archive_name(name, folder_id, 'Contacts')}`;
}

/** The path, without extension, that a contact's files share inside its folder. */
export function contact_base_path(directory: string, entry: ContactManifestEntry): string {
  return `${directory}/${readable_archive_name(entry.display_name, entry.contact_id, 'contact')}`;
}

/** What a run wrote and what it could not, for the archive's `contacts.json`. */
export interface ContactsIndexContent {
  readonly manifest: ContactsSnapshotManifest;
  readonly directories: ReadonlyMap<string, string>;
  readonly saved: readonly SavedContact[];
  readonly left_out: readonly LeftOutContactObject[];
  readonly visit: ItemSaveVisit;
}

/**
 * Top-level `contacts.json`: the snapshot, its folders, every contact written with its files, and
 * what the archive lacks. `complete` is false when anything was left out or the run stopped early,
 * so a partial archive cannot be mistaken for a whole one.
 */
export function contacts_index_document(content: ContactsIndexContent): string {
  const { manifest, directories, saved, left_out, visit } = content;
  const document = {
    save_format_version: CONTACTS_SAVE_FORMAT_VERSION,
    snapshot_id: manifest.snapshot_id,
    mailbox_id: manifest.mailbox_id,
    snapshot_created_at: manifest.created_at,
    complete: !visit.interrupted && left_out.length === 0,
    interrupted: visit.interrupted,
    contacts_in_snapshot: manifest.entries.length,
    contacts_not_reached: manifest.entries.length - visit.processed,
    folders: manifest.folders.map((folder) => ({
      folder_id: folder.folder_id,
      display_name: folder.display_name,
      path: folder.path,
      archive_folder: directories.get(folder.folder_id),
    })),
    contacts: saved.map(({ entry, vcard, json, photo }) => ({
      contact_id: entry.contact_id,
      folder_id: entry.folder_id,
      display_name: entry.display_name,
      vcard,
      json,
      photo: photo ?? null,
    })),
    left_out: left_out.map(({ entry, object, reason }) => ({
      contact_id: entry.contact_id,
      folder_id: entry.folder_id,
      display_name: entry.display_name,
      object,
      reason,
    })),
  };
  return JSON.stringify(document, null, 2);
}
