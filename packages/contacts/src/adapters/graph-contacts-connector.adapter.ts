import type { Client } from '@microsoft/microsoft-graph-client';
import { GRAPH_CLIENT_TOKEN, probe_graph_read } from '@wisecom/atlas-m365-graph';
import type {
  ContactFolderDelta,
  ContactsConnector,
  DeltaPageLimit,
  GraphContactFolder,
  GraphContactPayload,
  MailboxRef,
} from '@wisecom/atlas-types';
import { inject, injectable } from 'inversify';
import { fetch_folder_delta } from '@/adapters/graph-contacts-delta';
import { create_contact_folder, list_contact_folders } from '@/adapters/graph-contacts-folders';
import { mailbox_url } from '@/adapters/graph-contacts-requests';
import { find_contact_folder } from '@/adapters/graph-contacts-folder-lookup';
import {
  create_contact,
  fetch_contact_photo,
  list_contact_ids_with_attachments,
  list_folder_contacts,
  update_contact,
  upload_contact_photo,
} from '@/adapters/graph-contacts-items';

/** Microsoft Graph implementation of the personal contacts connector. */
@injectable()
export class GraphContactsConnector implements ContactsConnector {
  constructor(@inject(GRAPH_CLIENT_TOKEN) private readonly _client: Client) {}

  /** Reads one contact folder's id, which needs the same permission as every contact read. */
  async probe_availability(mailbox: MailboxRef): Promise<void> {
    await probe_graph_read(
      this._client,
      `${mailbox_url(mailbox.mailbox_id)}/contactFolders?$top=1&$select=id`,
    );
  }

  /** Lists the default Contacts folder first, then every descendant folder. */
  async list_contact_folders(mailbox: MailboxRef): Promise<GraphContactFolder[]> {
    return list_contact_folders(this._client, mailbox.mailbox_id);
  }

  /** Reads one folder by id with its path; undefined when Graph confirmed it gone with a 404. */
  async find_contact_folder(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<GraphContactFolder | undefined> {
    return find_contact_folder(this._client, mailbox.mailbox_id, folder_id);
  }

  /** Reads one folder's contact changes since `delta_link`, or the full folder when absent. */
  async fetch_contact_delta(
    mailbox: MailboxRef,
    folder_id: string,
    delta_link?: string,
    limit?: DeltaPageLimit,
  ): Promise<ContactFolderDelta> {
    return fetch_folder_delta(this._client, mailbox.mailbox_id, folder_id, delta_link, limit);
  }

  /** Lists the ids of a folder's contacts that carry an attachment and so may have a photo. */
  async list_contact_ids_with_attachments(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<Set<string>> {
    return list_contact_ids_with_attachments(this._client, mailbox.mailbox_id, folder_id);
  }

  /** Returns the contact's photo bytes, or `undefined` when the contact has none. */
  async fetch_contact_photo(
    mailbox: MailboxRef,
    folder_id: string,
    contact_id: string,
  ): Promise<Uint8Array | undefined> {
    return fetch_contact_photo(this._client, mailbox.mailbox_id, folder_id, contact_id);
  }

  /** Lists the contacts currently in a folder. */
  async list_folder_contacts(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<GraphContactPayload[]> {
    return list_folder_contacts(this._client, mailbox.mailbox_id, folder_id);
  }

  /** Creates a child folder under `parent_folder_id`. */
  async create_contact_folder(
    mailbox: MailboxRef,
    parent_folder_id: string,
    display_name: string,
  ): Promise<GraphContactFolder> {
    return create_contact_folder(this._client, mailbox.mailbox_id, parent_folder_id, display_name);
  }

  /** Creates a contact in a folder and returns its new id. */
  async create_contact(
    mailbox: MailboxRef,
    folder_id: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    return create_contact(this._client, mailbox.mailbox_id, folder_id, payload);
  }

  /** Sets a contact's photo. */
  async upload_contact_photo(
    mailbox: MailboxRef,
    folder_id: string,
    contact_id: string,
    photo: Uint8Array,
  ): Promise<void> {
    return upload_contact_photo(this._client, mailbox.mailbox_id, folder_id, contact_id, photo);
  }

  /** Changes only the fields and extended properties `patch` names. */
  async update_contact(
    mailbox: MailboxRef,
    folder_id: string,
    contact_id: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return update_contact(this._client, mailbox.mailbox_id, folder_id, contact_id, patch);
  }
}
