import { describe, expect, it } from 'vitest';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import {
  graph_drive_create_folder,
  graph_drive_upload_small_file,
} from '@/restore/graph-drive-restore';

const SITE_LIBRARY = '/sites/site-1/drives/library-1';

/** The shared restore writes address whatever drive path the provider binds them to (#1041). */
describe('graph-drive-restore', () => {
  it('creates a folder under an item parent of the given drive path', async () => {
    const { client, calls } = stub_graph_client(() => ({ id: 'folder-1' }));

    const id = await graph_drive_create_folder(client, SITE_LIBRARY, 'parent-9', 'Q1');

    expect(id).toBe('folder-1');
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ['post', `${SITE_LIBRARY}/items/parent-9/children`],
    ]);
  });

  it('stamps timestamps on the uploaded item under the same drive path', async () => {
    const { client, calls } = stub_graph_client((call) =>
      call.method === 'put' ? { id: 'item-7' } : {},
    );

    const id = await graph_drive_upload_small_file(
      client,
      SITE_LIBRARY,
      'root',
      'a b.txt',
      Buffer.from('x'),
      {
        conflict_behavior: 'replace',
        file_system_info: { last_modified_at: '2026-01-02T03:04:05Z' },
      },
    );

    expect(id).toBe('item-7');
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ['put', `${SITE_LIBRARY}/root:/a%20b.txt:/content?@microsoft.graph.conflictBehavior=replace`],
      ['patch', `${SITE_LIBRARY}/items/item-7`],
    ]);
  });
});
