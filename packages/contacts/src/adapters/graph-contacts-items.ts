import type { Client } from '@microsoft/microsoft-graph-client';
import { get_graph_bytes } from '@wisecom/atlas-m365-graph';
import { extended_properties_expand } from '@wisecom/atlas-core/services/shared/restore-target/atlas-extended-property';
import type { GraphContactPayload } from '@wisecom/atlas-types';
import {
  CONTACTS_READ,
  CONTACTS_READ_WRITE,
  CREATE_ONCE,
  WRITE_FINISHES_ONCE_SENT,
  IMMUTABLE_ID_PREFER,
  collect_item_listing,
  collect_pages,
  graph_call,
  is_not_found,
  mailbox_url,
  string_field,
} from '@/adapters/graph-contacts-requests';
import { HAS_ATTACHMENTS_PROPERTY_ID } from '@/services/shared/contact-attachment-flag';
import { PHOTO_STATE_PROPERTY_ID, SOURCE_CONTACT_PROPERTY_ID } from '@/services/shared/source-tag';

/** The Atlas restore tags, and whether the contact carries an attachment, as a photo is one. */
const MATCH_PROPERTY_IDS = [
  SOURCE_CONTACT_PROPERTY_ID,
  PHOTO_STATE_PROPERTY_ID,
  HAS_ATTACHMENTS_PROPERTY_ID,
];

/** The fields restore matches on: identity fields plus `MATCH_PROPERTY_IDS`. */
const MATCH_QUERY =
  '$select=displayName,emailAddresses,businessPhones,homePhones,mobilePhone,companyName' +
  `&$top=100&$expand=${extended_properties_expand(MATCH_PROPERTY_IDS)}`;

/** Ids only, filtered on the server to contacts that carry an attachment. */
const WITH_ATTACHMENTS_QUERY =
  '$select=id&$top=1000&$filter=' +
  encodeURIComponent(
    `singleValueExtendedProperties/Any(ep: ep/id eq '${HAS_ATTACHMENTS_PROPERTY_ID}'` +
      ' and cast(ep/value, Edm.Boolean) eq true)',
  );

function folder_contacts_url(mailbox_id: string, folder_id: string): string {
  return `${mailbox_url(mailbox_id)}/contactFolders/${encodeURIComponent(folder_id)}/contacts`;
}

function contact_url(mailbox_id: string, folder_id: string, contact_id: string): string {
  return `${folder_contacts_url(mailbox_id, folder_id)}/${encodeURIComponent(contact_id)}`;
}

/**
 * Lists every contact currently in a folder under its immutable id, which is the id a backup
 * records, with the fields restore matches on and the Atlas source tag.
 *
 * @throws ListingIncompleteError when the listing ends before every contact was listed.
 */
export async function list_folder_contacts(
  client: Client,
  mailbox_id: string,
  folder_id: string,
): Promise<GraphContactPayload[]> {
  const contacts = {
    url: folder_contacts_url(mailbox_id, folder_id),
    query: MATCH_QUERY,
    item_class: 'IPM.Contact',
    listing: 'contacts in the target folder',
  };
  return collect_item_listing<GraphContactPayload>(
    client,
    contacts,
    CONTACTS_READ,
    IMMUTABLE_ID_PREFER,
  );
}

/**
 * Lists the immutable ids of a folder's contacts that carry any attachment. A contact outside
 * this set has no photo; one inside it may have one.
 */
export async function list_contact_ids_with_attachments(
  client: Client,
  mailbox_id: string,
  folder_id: string,
): Promise<Set<string>> {
  const contacts = await collect_pages<{ readonly id?: unknown }>(
    client,
    `${folder_contacts_url(mailbox_id, folder_id)}?${WITH_ATTACHMENTS_QUERY}`,
    CONTACTS_READ,
    IMMUTABLE_ID_PREFER,
  );
  const ids = new Set<string>();
  for (const contact of contacts) {
    if (typeof contact.id === 'string') ids.add(contact.id);
  }
  return ids;
}

/**
 * Reads a contact's photo bytes, or `undefined` on a 404. A contact whose attachment is not a photo
 * answers 404, and so can one with a photo during an incident, so the backup judges the answer.
 */
export async function fetch_contact_photo(
  client: Client,
  mailbox_id: string,
  folder_id: string,
  contact_id: string,
): Promise<Uint8Array | undefined> {
  const url = `${contact_url(mailbox_id, folder_id, contact_id)}/photo/$value`;
  try {
    const body = await graph_call(CONTACTS_READ, () => get_graph_bytes(client.api(url)));
    return new Uint8Array(body);
  } catch (err) {
    if (is_not_found(err)) return undefined;
    throw err;
  }
}

/** Creates a contact in a folder and returns its id. */
export async function create_contact(
  client: Client,
  mailbox_id: string,
  folder_id: string,
  payload: Readonly<Record<string, unknown>>,
): Promise<string> {
  const created: unknown = await graph_call(
    CONTACTS_READ_WRITE,
    (signal) =>
      client.api(folder_contacts_url(mailbox_id, folder_id)).option('signal', signal).post(payload),
    CREATE_ONCE,
  );
  return string_field(created, 'id');
}

/** Sets a contact's photo to JPEG-typed bytes. */
export async function upload_contact_photo(
  client: Client,
  mailbox_id: string,
  folder_id: string,
  contact_id: string,
  photo: Uint8Array,
): Promise<void> {
  const url = `${contact_url(mailbox_id, folder_id, contact_id)}/photo/$value`;
  await graph_call(
    CONTACTS_READ_WRITE,
    () => client.api(url).header('Content-Type', 'image/jpeg').put(Buffer.from(photo)),
    WRITE_FINISHES_ONCE_SENT,
  );
}

/** Changes only the fields and extended properties `patch` names on a contact. */
export async function update_contact(
  client: Client,
  mailbox_id: string,
  folder_id: string,
  contact_id: string,
  patch: Readonly<Record<string, unknown>>,
): Promise<void> {
  await graph_call(
    CONTACTS_READ_WRITE,
    () => client.api(contact_url(mailbox_id, folder_id, contact_id)).patch(patch),
    WRITE_FINISHES_ONCE_SENT,
  );
}
