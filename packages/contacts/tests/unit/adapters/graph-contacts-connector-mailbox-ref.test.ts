import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import type { ContactsConnector, MailboxRef } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { describe, expect, it } from 'vitest';

import { GraphContactsConnector } from '@/adapters/graph-contacts-connector.adapter';

/**
 * Issue #1083. Every Graph request the contacts connector sends addresses the mailbox its
 * `MailboxRef` names, and never the tenant: the tenant only picks the Graph client.
 */

const MAILBOX: MailboxRef = {
  tenant_id: 'tenant-0000-1111',
  mailbox_id: '00000000-0000-0000-0000-00000000beef',
};

/** One answer that satisfies every contacts read and write the connector parses as JSON. */
const ANSWER = {
  id: 'graph-id',
  displayName: 'Team',
  value: [],
  '@odata.deltaLink': 'https://graph.example.com/delta?token=next',
};

/** Answers a photo download with bytes, and every other request with `ANSWER`. */
function answer(call: GraphCall): unknown {
  return call.url.endsWith('/photo/$value') ? new Response(new Uint8Array([1, 2, 3])) : ANSWER;
}

function recording_connector(): { connector: ContactsConnector; calls: GraphCall[] } {
  const graph = stub_graph_client(answer);
  return {
    connector: new GraphContactsConnector(graph.client as unknown as Client),
    calls: graph.calls,
  };
}

/** Each connector method, called with `MAILBOX`. */
const CALLS: [string, (c: ContactsConnector) => Promise<unknown>][] = [
  ['list_contact_folders', (c) => c.list_contact_folders(MAILBOX)],
  ['fetch_contact_delta', (c) => c.fetch_contact_delta(MAILBOX, 'folder-1')],
  [
    'list_contact_ids_with_attachments',
    (c) => c.list_contact_ids_with_attachments(MAILBOX, 'folder-1'),
  ],
  ['fetch_contact_photo', (c) => c.fetch_contact_photo(MAILBOX, 'folder-1', 'contact-1')],
  ['list_folder_contacts', (c) => c.list_folder_contacts(MAILBOX, 'folder-1')],
  ['create_contact_folder', (c) => c.create_contact_folder(MAILBOX, 'folder-1', 'Team')],
  ['create_contact', (c) => c.create_contact(MAILBOX, 'folder-1', { displayName: 'Contact' })],
  [
    'upload_contact_photo',
    (c) => c.upload_contact_photo(MAILBOX, 'folder-1', 'contact-1', new Uint8Array([1, 2, 3])),
  ],
  ['update_contact', (c) => c.update_contact(MAILBOX, 'folder-1', 'contact-1', {})],
];

describe('GraphContactsConnector addresses the mailbox its ref names (issue #1083)', () => {
  it.each(CALLS)('%s', async (_label, call) => {
    const { connector, calls } = recording_connector();

    await call(connector);

    const urls = calls.map((sent) => sent.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(`/users/${MAILBOX.mailbox_id}/`)).toBe(true);
      expect(url).not.toContain(MAILBOX.tenant_id);
    }
  });
});
