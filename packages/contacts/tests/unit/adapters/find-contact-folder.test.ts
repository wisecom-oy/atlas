/**
 * Issue #1131. A contact folder the previous snapshot holds that the listing leaves out is read
 * directly before its contacts are recorded as removed. Only a 404 that persists through every
 * read of the in-run confirmation rule (#864) counts as gone, and a folder that still exists gets
 * the path the listing would have given it.
 */

import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError } from '@wisecom/atlas-types';
import {
  graph_error,
  stub_graph_client,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';

import { find_contact_folder } from '@/adapters/graph-contacts-folder-lookup';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const SELECT = '$select=id,displayName,parentFolderId';
const url_of = (folder_id: string): string =>
  `/users/${MAILBOX}/contactFolders/${folder_id}?${SELECT}`;

/** The folders Graph holds, by id: the default folder, a child, and a grandchild. */
const FOLDERS: Record<string, unknown> = {
  contacts: { id: 'f-root', displayName: 'Contacts', parentFolderId: 'f-msgroot' },
  'f-team': { id: 'f-team', displayName: 'Team', parentFolderId: 'f-root' },
  'f-vendors': { id: 'f-vendors', displayName: 'Vendors', parentFolderId: 'f-team' },
  'f-outside': { id: 'f-outside', displayName: 'Outside', parentFolderId: 'f-msgroot' },
  'f-msgroot': { id: 'f-msgroot', displayName: 'Top of Information Store' },
};

/** A stub client that answers each folder read from `FOLDERS`, or through `override` when given. */
function client_for(override?: (url: string, count: number) => unknown) {
  let count = 0;
  const graph = stub_graph_client((call) => {
    count += 1;
    if (override !== undefined) {
      const answer = override(call.url, count);
      if (answer !== undefined) return answer;
    }
    const id = decodeURIComponent(call.url.split('/contactFolders/')[1]!.split('?')[0]!);
    const folder = FOLDERS[id];
    if (folder === undefined) throw graph_error(404, 'ErrorItemNotFound');
    return folder;
  });
  const urls = (): string[] => graph.calls.map((call) => call.url);
  return { client: graph.client as unknown as Client, urls };
}

/** Reads `folder_id`, advancing fake time through every wait; a failure comes back as `error`. */
async function find(client: Client, folder_id: string): Promise<unknown> {
  const outcome = find_contact_folder(client, MAILBOX, folder_id).catch((error: unknown) => ({
    error,
  }));
  await vi.runAllTimersAsync();
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('find_contact_folder', () => {
  it('returns a child of the default folder with its one-level path', async () => {
    const { client, urls } = client_for();

    await expect(find(client, 'f-team')).resolves.toEqual({
      id: 'f-team',
      display_name: 'Team',
      path: ['Team'],
    });
    expect(urls()).toEqual([url_of('f-team'), url_of('contacts')]);
  });

  it('builds a nested folder path by reading its parents up to the default folder', async () => {
    const { client, urls } = client_for();

    await expect(find(client, 'f-vendors')).resolves.toEqual({
      id: 'f-vendors',
      display_name: 'Vendors',
      path: ['Team', 'Vendors'],
    });
    expect(urls()).toEqual([url_of('f-vendors'), url_of('contacts'), url_of('f-team')]);
  });

  it('returns undefined only after the 404 persisted through all three reads', async () => {
    const { client, urls } = client_for();

    await expect(find(client, 'f-gone')).resolves.toBeUndefined();
    expect(urls()).toEqual([url_of('f-gone'), url_of('f-gone'), url_of('f-gone')]);
  });

  it('returns the folder when a 404 clears on the next read', async () => {
    const { client } = client_for((url, count) => {
      if (count === 1 && url === url_of('f-team')) throw graph_error(404, 'ErrorItemNotFound');
      return undefined;
    });

    await expect(find(client, 'f-team')).resolves.toMatchObject({ id: 'f-team' });
  });

  it('reports another 4xx that persists as GraphUnavailableError, never as gone', async () => {
    const { client } = client_for(() => {
      throw graph_error(400, 'invalidRequest');
    });

    const { error } = (await find(client, 'f-team')) as { error: unknown };

    expect(error).toBeInstanceOf(GraphUnavailableError);
  });

  it('refuses a folder that does not sit below the default Contacts folder', async () => {
    const { client } = client_for();

    const { error } = (await find(client, 'f-outside')) as { error: unknown };

    expect((error as Error).message).toBe(
      'Contact folder f-outside does not sit below the default Contacts folder',
    );
  });
});
