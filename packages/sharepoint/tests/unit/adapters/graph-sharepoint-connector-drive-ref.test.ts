import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import type { DriveRef, SharePointSiteConnector } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { describe, expect, it } from 'vitest';

import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

/**
 * Issue #1083. Every Graph request the SharePoint connector sends for a ref or a site lookup
 * addresses the site and library it names, and never the tenant: the tenant only picks the Graph
 * client. The site travels in the ref's `owner_id`.
 */

const SITE_ID =
  'contoso.sharepoint.com,00000000-0000-0000-0000-00000000beef,00000000-0000-0000-0000-00000000beee';
const LIBRARY: DriveRef = {
  tenant_id: 'tenant-0000-1111',
  owner_id: SITE_ID,
  drive_id: 'b!library-0000',
};
const SITE = `/sites/${SITE_ID}`;

/** One answer that satisfies every read and write below. */
const ANSWER = {
  id: SITE_ID,
  name: 'Documents',
  displayName: 'Site',
  webUrl: 'https://contoso.sharepoint.com/sites/example',
  value: [],
  '@odata.deltaLink': 'https://graph.example.com/delta?token=next',
};

function recording_connector(): { connector: SharePointSiteConnector; calls: GraphCall[] } {
  const graph = stub_graph_client(() => ANSWER);
  return {
    connector: new GraphSharePointConnector(graph.client as unknown as Client),
    calls: graph.calls,
  };
}

const LOOKUP = { tenant_id: LIBRARY.tenant_id, site_url_or_id: SITE_ID };

/** Each ref-taking method, and the prefix its request must start with. */
const CALLS: [string, (c: SharePointSiteConnector) => Promise<unknown>, string][] = [
  ['resolve_site', (c) => c.resolve_site(LOOKUP), `${SITE}?`],
  ['list_subsites', (c) => c.list_subsites(LIBRARY), `${SITE}/sites?`],
  ['list_document_libraries', (c) => c.list_document_libraries(LIBRARY), `${SITE}/drives?`],
  [
    'document_library_exists',
    (c) => c.document_library_exists(LIBRARY),
    `/drives/${LIBRARY.drive_id}?`,
  ],
  ['fetch_delta', (c) => c.fetch_delta(LIBRARY), `/drives/${LIBRARY.drive_id}/`],
  [
    'fetch_item_by_id',
    (c) => c.fetch_item_by_id(LIBRARY, 'item-1'),
    `/drives/${LIBRARY.drive_id}/`,
  ],
  [
    'create_folder',
    (c) => c.create_folder(LIBRARY, 'parent-1', 'Plans'),
    `${SITE}/drives/${LIBRARY.drive_id}/`,
  ],
];

describe('GraphSharePointConnector addresses the site and library its ref names (issue #1083)', () => {
  it.each(CALLS)('%s', async (_label, call, prefix) => {
    const { connector, calls } = recording_connector();

    await call(connector);

    const urls = calls.map((sent) => sent.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(prefix)).toBe(true);
      expect(url).not.toContain(LIBRARY.tenant_id);
    }
  });
});
