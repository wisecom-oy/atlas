import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  graph_error,
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { binary_graph_response } from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import type { SharePointDeltaItem } from '@wisecom/atlas-types';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

/**
 * The connector's content and write calls driven through a stubbed Graph client: file and version
 * downloads, uploads, folder creation, and the sharing reads and writes it hands to the drive code.
 */

const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const DRIVE = 'drive-1';
const BYTES = Buffer.from('file-bytes');
const DOWNLOAD_URL = 'https://cdn.example.invalid/download';
const VERSION_CONTENT = `/drives/${DRIVE}/items/item-1/versions/2.0/content`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function connector_over(route: (call: GraphCall) => unknown) {
  const { client, calls } = stub_graph_client(route);
  return { connector: new GraphSharePointConnector(client as never), calls };
}

function file_item(overrides: Partial<SharePointDeltaItem> = {}): SharePointDeltaItem {
  return {
    drive_id: DRIVE,
    item_id: 'item-1',
    kind: 'file',
    file_name: 'Report.docx',
    parent_path: '/',
    size_bytes: BYTES.length,
    deleted: false,
    ...overrides,
  } as SharePointDeltaItem;
}

async function drain(stream: AsyncIterable<Buffer | Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('GraphSharePointConnector downloads', () => {
  it('downloads a small file from its pre-authenticated URL without asking Graph', async () => {
    const fetch_stub = vi.fn(async () => binary_graph_response(BYTES));
    vi.stubGlobal('fetch', fetch_stub);
    const { connector, calls } = connector_over(() => {
      throw new Error('Graph should not be called');
    });

    const content = await connector.download_file_content(
      file_item({ download_url: DOWNLOAD_URL }),
    );

    expect(content).toEqual(BYTES);
    expect(calls).toEqual([]);
    expect(fetch_stub).toHaveBeenCalledWith(DOWNLOAD_URL, expect.anything());
  });

  it('resolves a fresh download URL from the item', async () => {
    const { connector, calls } = connector_over(() => ({
      '@microsoft.graph.downloadUrl': DOWNLOAD_URL,
    }));

    expect(await connector.resolve_download_url(file_item())).toBe(DOWNLOAD_URL);
    expect(calls).toEqual([
      {
        method: 'get',
        url: `/drives/${DRIVE}/items/item-1`,
        select: '@microsoft.graph.downloadUrl',
      },
    ]);
  });

  it('buffers a historical version from the version content endpoint', async () => {
    const { connector, calls } = connector_over(() => binary_graph_response(BYTES));

    const content = await connector.download_file_version(DRIVE, 'item-1', '2.0', BYTES.length);

    expect(content).toEqual(BYTES);
    expect(calls.map((call) => call.url)).toEqual([VERSION_CONTENT]);
  });

  it('buffers a version whose size was not recorded', async () => {
    const { connector } = connector_over(() => binary_graph_response(BYTES));

    expect(await connector.download_file_version(DRIVE, 'item-1', '2.0')).toEqual(BYTES);
  });

  it('streams a historical version without buffering it', async () => {
    const { connector, calls } = connector_over(() => binary_graph_response(BYTES));

    const stream = await connector.stream_file_version(DRIVE, 'item-1', '2.0');

    expect(await drain(stream)).toEqual(BYTES);
    expect(calls.map((call) => call.url)).toEqual([VERSION_CONTENT]);
  });
});

describe('GraphSharePointConnector restore writes', () => {
  it('creates a folder under the parent in the site library and returns its id', async () => {
    const { connector, calls } = connector_over(() => ({ id: 'folder-9' }));

    const id = await connector.create_folder(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      'root',
      'Reports',
    );

    expect(id).toBe('folder-9');
    expect(calls[0]).toMatchObject({
      method: 'post',
      url: `/sites/${SITE}/drives/${DRIVE}/root/children`,
      body: { name: 'Reports', folder: {} },
    });
  });

  it('uploads a small file with the requested conflict behaviour and stamps its timestamps', async () => {
    const { connector, calls } = connector_over(({ method }) =>
      method === 'put' ? { id: 'file-3' } : {},
    );
    const captured = {
      created_at: '2020-01-01T00:00:00Z',
      last_modified_at: '2021-01-01T00:00:00Z',
    };

    const id = await connector.upload_small_file(
      {
        tenant_id: 'tenant',
        owner_id: SITE,
        drive_id: DRIVE,
        parent_id: 'parent-1',
        file_name: 'Report.docx',
      },
      BYTES,
      { conflict_behavior: 'replace', file_system_info: captured },
    );

    expect(id).toBe('file-3');
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `put /sites/${SITE}/drives/${DRIVE}/items/parent-1:/Report.docx:/content?@microsoft.graph.conflictBehavior=replace`,
      `patch /sites/${SITE}/drives/${DRIVE}/items/file-3`,
    ]);
  });

  it('uploads a large file through an upload session', async () => {
    const fetch_stub = vi.fn(async () => new Response('{"id":"file-4"}', { status: 201 }));
    vi.stubGlobal('fetch', fetch_stub);
    const { connector, calls } = connector_over(() => ({ uploadUrl: 'https://upload.test/s1' }));

    await connector.upload_large_file(
      {
        tenant_id: 'tenant',
        owner_id: SITE,
        drive_id: DRIVE,
        parent_id: 'root',
        file_name: 'Archive.zip',
      },
      Buffer.alloc(32),
      { conflict_behavior: 'fail' },
    );

    expect(calls).toEqual([
      {
        method: 'post',
        url: `/sites/${SITE}/drives/${DRIVE}/root:/Archive.zip:/createUploadSession`,
        body: { item: { '@microsoft.graph.conflictBehavior': 'fail' } },
      },
    ]);
    expect(fetch_stub).toHaveBeenCalledWith(
      'https://upload.test/s1',
      expect.objectContaining({ method: 'PUT' }),
    );
  });
});

describe('GraphSharePointConnector sharing', () => {
  function batch_answer(body: unknown) {
    return ({ body: request }: GraphCall) => {
      const requests = (request as { requests: Array<{ id: string }> }).requests;
      return { responses: requests.map(({ id }) => ({ id, status: 200, body })) };
    };
  }

  it('reads item permissions through a `$batch` request', async () => {
    const grant = {
      roles: ['read'],
      grantedToV2: { user: { id: 'u-1', displayName: 'Jane Roe' } },
    };
    const { connector, calls } = connector_over(batch_answer({ value: [grant] }));

    const found = await connector.fetch_item_permissions(DRIVE, ['item-1']);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(['post /$batch']);
    expect(found.get('item-1')).toEqual([
      { roles: ['read'], granted_to: { type: 'user', id: 'u-1', display_name: 'Jane Roe' } },
    ]);
  });

  it('reads folder colours from each folder list item through a `$batch` request', async () => {
    const { connector, calls } = connector_over(batch_answer({ _ColorHex: '3' }));

    const found = await connector.fetch_folder_colors(DRIVE, ['folder-1']);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(['post /$batch']);
    expect(found.get('folder-1')).toEqual({ color_hex: '3' });
  });

  it('grants access by invitation without sending an email', async () => {
    const { connector, calls } = connector_over(() => ({ value: [] }));

    const outcome = await connector.grant_item_access(DRIVE, 'item-1', {
      recipient: { email: 'user@example.com' },
      roles: ['read'],
    });

    expect(outcome).toEqual({ status: 'applied' });
    expect(calls[0]).toMatchObject({
      method: 'post',
      url: `/drives/${DRIVE}/items/item-1/invite`,
      body: { recipients: [{ email: 'user@example.com' }], sendInvitation: false },
    });
  });

  it('reports a sharing link the site forbids as a refusal rather than a failure', async () => {
    const { connector, calls } = connector_over(() => {
      throw graph_error(403, 'notAllowed', 'Sharing has been disabled on this site.');
    });

    const outcome = await connector.create_item_link(DRIVE, 'item-1', {
      type: 'view',
      scope: 'anonymous',
    });

    expect(outcome.status).toBe('refused');
    expect(calls[0]?.url).toBe(`/drives/${DRIVE}/items/item-1/createLink`);
  });
});
