import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import type { DriveRef, OneDriveConnector } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { describe, expect, it } from 'vitest';

import { GraphOneDriveConnector } from '@/adapters/graph-onedrive-connector.adapter';

/**
 * Issue #1083. Every Graph request the OneDrive connector sends for a ref addresses the owner and
 * drive the ref names, and never the tenant: the tenant only picks the Graph client.
 */

const DRIVE: DriveRef = {
  tenant_id: 'tenant-0000-1111',
  owner_id: '00000000-0000-0000-0000-00000000beef',
  drive_id: 'b!drive-0000',
};
const OWNER_DRIVE = `/users/${DRIVE.owner_id}/drives/${DRIVE.drive_id}/`;

/** One answer that satisfies every read and write below. */
const ANSWER = {
  id: 'graph-id',
  name: 'OneDrive',
  value: [{ id: DRIVE.drive_id, name: 'OneDrive' }],
  '@odata.deltaLink': 'https://graph.example.com/delta?token=next',
};

function recording_connector(): { connector: OneDriveConnector; calls: GraphCall[] } {
  const graph = stub_graph_client(() => ANSWER);
  return {
    connector: new GraphOneDriveConnector(graph.client as unknown as Client),
    calls: graph.calls,
  };
}

/** Each ref-taking method, called with `DRIVE`, and the prefix its request must start with. */
const CALLS: [string, (c: OneDriveConnector) => Promise<unknown>, string][] = [
  ['list_drives', (c) => c.list_drives(DRIVE), `/users/${DRIVE.owner_id}/drives?`],
  ['fetch_delta', (c) => c.fetch_delta(DRIVE), OWNER_DRIVE],
  ['fetch_item_by_id', (c) => c.fetch_item_by_id(DRIVE, 'item-1'), `/drives/${DRIVE.drive_id}/`],
  ['create_folder in the root', (c) => c.create_folder(DRIVE, 'root', 'Projects'), OWNER_DRIVE],
  ['create_folder in a folder', (c) => c.create_folder(DRIVE, 'parent-1', 'Plans'), OWNER_DRIVE],
];

describe('GraphOneDriveConnector addresses the drive its ref names (issue #1083)', () => {
  it.each(CALLS)('%s', async (_label, call, prefix) => {
    const { connector, calls } = recording_connector();

    await call(connector);

    const urls = calls.map((sent) => sent.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(prefix)).toBe(true);
      expect(url).not.toContain(DRIVE.tenant_id);
    }
  });
});
