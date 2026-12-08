import { Box, Text } from 'ink';
import type {
  ContactManifestEntry,
  ContactsSnapshotManifest,
  ContactsStoredContact,
} from '@wisecom/atlas-types';
import { format_email_address, read_string } from '@/commands/shared/graph-field-format';
import type { SnapshotEntryLine } from '@/commands/shared/snapshot-entry-lines';
import { KeyValueList, type KeyValueItem } from '@/ui/components/key-value-list';
import { render_static_view } from '@/ui/render';

/** What a folder path reads as for the default Contacts folder, whose path is empty. */
const DEFAULT_FOLDER_LABEL = 'Contacts';

/**
 * The listing line of one contact: its ID, then with `reveal_labels` its folder path and name, and
 * whether a photo is stored. Folder names are chosen by the user and can be as personal as a
 * contact's name, so `-N` reveals both or neither.
 */
export function contact_entry_line(
  entry: ContactManifestEntry,
  manifest: ContactsSnapshotManifest,
  reveal_labels: boolean,
): SnapshotEntryLine {
  const photo = entry.photo_storage_key === undefined ? '' : 'photo';
  if (!reveal_labels) return { id: entry.contact_id, fields: ['HIDDEN', photo] };
  const folder = manifest.folders.find((f) => f.folder_id === entry.folder_id);
  return {
    id: entry.contact_id,
    fields: [
      folder ? format_folder_path(folder.path) : entry.folder_id,
      entry.display_name ?? '(no name)',
      photo,
    ],
  };
}

/** A folder's display-name chain as `Team / Sub`, or `Contacts` for the default folder. */
function format_folder_path(path: readonly string[]): string {
  return path.length === 0 ? DEFAULT_FOLDER_LABEL : path.join(' / ');
}

/** Prints one stored contact: its fields, then its personal notes when it has any. */
export async function print_stored_contact(stored: ContactsStoredContact): Promise<void> {
  const notes = read_string(stored.contact['personalNotes']);
  await render_static_view(
    <Box flexDirection="column">
      <KeyValueList items={contact_detail_items(stored)} />
      {notes ? <Text dimColor>{'-'.repeat(60)}</Text> : undefined}
      {notes ? <Text>{notes}</Text> : undefined}
    </Box>,
  );
}

/** The labelled fields of a stored contact; a field the contact does not carry is left out. */
function contact_detail_items(stored: ContactsStoredContact): KeyValueItem[] {
  const { contact } = stored;
  const name = stored.display_name ?? read_string(contact['displayName']);
  const items: KeyValueItem[] = [
    { label: 'Name', value: name || '(no name)' },
    { label: 'Folder', value: format_folder_path(stored.folder_path) },
  ];
  const optional: [string, string][] = [
    ['Company', read_string(contact['companyName'])],
    ['Job title', read_string(contact['jobTitle'])],
    ['Email', join_values(contact['emailAddresses'], format_email_address)],
    ['Business phone', join_values(contact['businessPhones'], read_string)],
    ['Mobile phone', read_string(contact['mobilePhone'])],
    ['Home phone', join_values(contact['homePhones'], read_string)],
    ['Birthday', read_string(contact['birthday']).slice(0, 10)],
  ];
  for (const [label, value] of optional) {
    if (value) items.push({ label, value });
  }
  items.push({ label: 'Photo', value: stored.has_photo ? 'stored' : 'none' });
  return items;
}

/** Formats each element of an array field and joins the non-empty results with commas. */
function join_values(values: unknown, format: (value: unknown) => string): string {
  if (!Array.isArray(values)) return '';
  return values.map(format).filter(Boolean).join(', ');
}
