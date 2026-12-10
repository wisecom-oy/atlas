import type { Client } from '@microsoft/microsoft-graph-client';
import type { GraphContactFolder } from '@wisecom/atlas-types';
import { graph_status_of, read_confirming_not_found } from '@wisecom/atlas-m365-graph';
import { CONTACTS_READ, get_json, mailbox_url } from '@/adapters/graph-contacts-requests';

interface FolderLookupPayload {
  readonly id: string;
  readonly displayName: string;
  readonly parentFolderId?: string | null;
}

const FOLDER_SELECT = '$select=id,displayName,parentFolderId';

/**
 * Exchange caps folder nesting well below this. A parent chain longer than it is a loop or a
 * backend fault, and following it further would never end.
 */
const MAX_FOLDER_DEPTH = 64;

/**
 * Reads one contact folder by id, for a folder the previous snapshot holds that the listing left
 * out (issue #1131). A 404 or other unclassified 4xx is read again before it is believed (#864): a
 * 404 taken on one read would record every contact of a folder that still exists as removed.
 *
 * A folder that still exists gets the display-name path the listing would have given it, built by
 * reading its parents up to the default Contacts folder, since restore recreates folders by path.
 *
 * @returns the folder, or undefined when Graph answered 404 on every read of it.
 * @throws GraphUnavailableError when another 4xx persisted through every read.
 * @throws Error when the folder does not sit below the default Contacts folder.
 */
export async function find_contact_folder(
  client: Client,
  mailbox_id: string,
  folder_id: string,
): Promise<GraphContactFolder | undefined> {
  const base = mailbox_url(mailbox_id);
  const folder = await read_folder_unless_gone(client, base, folder_id);
  if (folder === undefined) return undefined;
  const root = await read_folder(client, base, 'contacts');
  return {
    id: folder.id,
    display_name: folder.displayName,
    path: await path_below_root(client, base, folder, root.id),
  };
}

/** Reads a folder, or undefined when Graph answered 404 on every read. */
async function read_folder_unless_gone(
  client: Client,
  base: string,
  folder_id: string,
): Promise<FolderLookupPayload | undefined> {
  try {
    return await read_confirming_not_found(() => read_folder(client, base, folder_id));
  } catch (err) {
    if (graph_status_of(err) === 404) return undefined;
    throw err;
  }
}

function read_folder(
  client: Client,
  base: string,
  folder_id: string,
): Promise<FolderLookupPayload> {
  return get_json<FolderLookupPayload>(
    client,
    `${base}/contactFolders/${encodeURIComponent(folder_id)}?${FOLDER_SELECT}`,
    CONTACTS_READ,
  );
}

/** The display names from the default Contacts folder's child down to `folder`, read by parent id. */
async function path_below_root(
  client: Client,
  base: string,
  folder: FolderLookupPayload,
  root_id: string,
): Promise<string[]> {
  const path = [folder.displayName];
  let parent_id = folder.parentFolderId ?? undefined;
  while (parent_id !== root_id) {
    if (parent_id === undefined || path.length >= MAX_FOLDER_DEPTH) {
      throw new Error(`Contact folder ${folder.id} does not sit below the default Contacts folder`);
    }
    const parent = await read_folder(client, base, parent_id);
    path.unshift(parent.displayName);
    parent_id = parent.parentFolderId ?? undefined;
  }
  return path;
}
