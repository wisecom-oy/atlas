import { describe, expect, it } from 'vitest';
import {
  graph_error,
  stub_graph_client,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

/**
 * The connector's enumeration calls driven through a stubbed Graph client: sites, subsites,
 * document libraries and single-item reads, including how a 403 on each is classified.
 */

const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const DRIVE = 'drive-1';
const ROOT_SITE_CHECK = '/sites/root?$select=id';
const LIBRARIES = `/sites/${SITE}/drives?$select=id,name`;
const LIBRARIES_PAGE_2 = 'https://graph.microsoft.com/v1.0/sites/s/drives?$skiptoken=p2';

function connector_over(route: Parameters<typeof stub_graph_client>[0]) {
  const { client, calls } = stub_graph_client(route);
  return { connector: new GraphSharePointConnector(client as never), calls };
}

function site_record(id: string, path: string): Record<string, unknown> {
  return {
    id: `contoso.sharepoint.com,${id},00000000-0000-0000-0000-000000000000`,
    webUrl: `https://contoso.sharepoint.com/sites/${path}`,
    displayName: path,
  };
}

describe('GraphSharePointConnector.list_sites', () => {
  it('lists every site the tenant search returns across pages, skipping records without an id', async () => {
    const next = 'https://graph.microsoft.com/v1.0/sites?search=*&$skiptoken=p2';
    const { connector, calls } = connector_over(({ url }) =>
      url === next
        ? { value: [site_record('b', 'Beta')] }
        : { value: [site_record('a', 'Alpha'), { webUrl: 'no-id' }], '@odata.nextLink': next },
    );

    const sites = await connector.list_sites('tenant');

    expect(calls.map((call) => call.url)).toEqual([
      '/sites?search=*&$select=id,webUrl,displayName&$top=100',
      next,
    ]);
    expect(sites.map((site) => site.display_name)).toEqual(['Alpha', 'Beta']);
    expect(sites[0]).toMatchObject({
      site_url: 'https://contoso.sharepoint.com/sites/Alpha',
      kind: 'site',
    });
  });

  it('maps a site record without a URL or name to empty strings', async () => {
    const { connector } = connector_over(() => ({
      value: [
        {
          id: 'contoso.sharepoint.com,00000000-0000-0000-0000-00000000000a,00000000-0000-0000-0000-00000000000b',
        },
      ],
    }));

    const [site] = await connector.list_sites('tenant');

    expect(site).toMatchObject({ site_url: '', display_name: '' });
  });
});

describe('GraphSharePointConnector.list_subsites', () => {
  it('walks the subsite tree through the direct-subsite listing of each site', async () => {
    const child_a = site_record('a', 'Parent/A');
    const child_b = site_record('b', 'Parent/B');
    const grandchild = site_record('c', 'Parent/A/C');
    const page_2 = 'https://graph.microsoft.com/v1.0/sites/parent/sites?$skiptoken=p2';
    const { connector, calls } = connector_over(({ url }) => {
      if (url === `/sites/${SITE}/sites?$select=id,webUrl,displayName`) {
        return { value: [child_a, { displayName: 'no id' }], '@odata.nextLink': page_2 };
      }
      if (url === page_2) return { value: [child_b] };
      // Children are addressed by their canonical id, without the hostname segment.
      if (url.startsWith('/sites/a,')) return { value: [grandchild] };
      return {};
    });

    const tree = await connector.list_subsites({ tenant_id: 'tenant', owner_id: SITE });

    expect(tree.sites.map((site) => site.display_name)).toEqual([
      'Parent/A',
      'Parent/B',
      'Parent/A/C',
    ]);
    expect(tree.errors).toEqual([]);
    expect(tree.warnings).toEqual([]);
    expect(calls).toHaveLength(5);
  });

  it('records a subsite listing Graph refuses as an error and keeps the rest of the tree', async () => {
    const locked = site_record('locked', 'Parent/Locked');
    const { connector } = connector_over(({ url }) => {
      if (url.startsWith(`/sites/${SITE}/`)) return { value: [locked] };
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    const tree = await connector.list_subsites({ tenant_id: 'tenant', owner_id: SITE });

    expect(tree.sites.map((site) => site.display_name)).toEqual(['Parent/Locked']);
    expect(tree.errors).toHaveLength(1);
    expect(tree.errors[0]).toContain('Could not list subsites of');
    expect(tree.errors[0]).toContain('Access denied');
  });
});

describe('GraphSharePointConnector.list_document_libraries', () => {
  it('follows continuation links and keeps every library that has an id', async () => {
    const { connector, calls } = connector_over(({ url }) =>
      url === LIBRARIES
        ? {
            value: [{ id: 'd-1', name: 'Documents' }, { name: 'no id' }],
            '@odata.nextLink': LIBRARIES_PAGE_2,
          }
        : { value: [{ id: 'd-2' }] },
    );

    const libraries = await connector.list_document_libraries({
      tenant_id: 'tenant',
      owner_id: SITE,
    });

    expect(calls.map((call) => call.url)).toEqual([LIBRARIES, LIBRARIES_PAGE_2]);
    expect(libraries).toEqual([
      { drive_id: 'd-1', drive_name: 'Documents' },
      { drive_id: 'd-2', drive_name: '' },
    ]);
  });

  it('returns no libraries for a page without a value', async () => {
    const { connector } = connector_over(() => ({}));

    expect(
      await connector.list_document_libraries({ tenant_id: 'tenant', owner_id: SITE }),
    ).toEqual([]);
  });

  it('reports a 403 as a refused site when the root site is readable', async () => {
    const { connector } = connector_over(({ url }) => {
      if (url === ROOT_SITE_CHECK) return { id: 'root' };
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(
      connector.list_document_libraries({ tenant_id: 'tenant', owner_id: SITE }),
    ).rejects.toMatchObject({
      name: 'GraphAccessRefusedError',
      code: 'ATLAS_ACCESS_REFUSED',
      site_id: SITE,
    });
  });

  it('reports a 403 as a missing permission when the root site is refused too', async () => {
    const { connector, calls } = connector_over(() => {
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(
      connector.list_document_libraries({ tenant_id: 'tenant', owner_id: SITE }),
    ).rejects.toMatchObject({
      name: 'MissingGraphPermissionsError',
      code: 'ATLAS_AUTH_DENIED',
    });
    expect(calls.map((call) => call.url)).toEqual([LIBRARIES, ROOT_SITE_CHECK]);
  });

  it('propagates a failure that is not an access refusal unchanged', async () => {
    const failure = graph_error(400, 'invalidRequest', 'Invalid request');
    const { connector, calls } = connector_over(() => {
      throw failure;
    });

    await expect(
      connector.list_document_libraries({ tenant_id: 'tenant', owner_id: SITE }),
    ).rejects.toBe(failure);
    expect(calls).toHaveLength(1);
  });
});

describe('GraphSharePointConnector.document_library_exists', () => {
  const LIBRARY = { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE };

  it('reads the drive by id and finds it', async () => {
    const { connector, calls } = connector_over(() => ({ id: DRIVE }));

    expect(await connector.document_library_exists(LIBRARY)).toBe(true);
    expect(calls.map((call) => call.url)).toEqual([`/drives/${DRIVE}?$select=id`]);
  });

  it('answers false only when Graph says there is no such item', async () => {
    const { connector } = connector_over(() => {
      throw graph_error(404, 'itemNotFound', 'Item not found');
    });

    expect(await connector.document_library_exists(LIBRARY)).toBe(false);
  });

  it.each([
    [404, 'UnknownError'],
    [400, 'invalidRequest'],
    [410, 'itemNotFound'],
  ])('throws on %i %s, which does not say the library is gone', async (status, code) => {
    const failure = graph_error(status, code, 'No answer');
    const { connector } = connector_over(() => {
      throw failure;
    });

    await expect(connector.document_library_exists(LIBRARY)).rejects.toBe(failure);
  });

  it('reports a 403 as a refused library when the root site is readable', async () => {
    const { connector } = connector_over(({ url }) => {
      if (url === ROOT_SITE_CHECK) return { id: 'root' };
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(connector.document_library_exists(LIBRARY)).rejects.toMatchObject({
      name: 'GraphAccessRefusedError',
      drive_id: DRIVE,
    });
  });
});

describe('GraphSharePointConnector.fetch_item_by_id', () => {
  const ITEM_URL = `/drives/${DRIVE}/items/item-1`;

  it('reads the item with the delta field selection and maps it like a delta item', async () => {
    const { connector, calls } = connector_over(() => ({
      id: 'item-1',
      name: 'Report.docx',
      size: 42,
      file: {},
      parentReference: { path: `/drives/${DRIVE}/root:/Reports` },
    }));

    const item = await connector.fetch_item_by_id(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      'item-1',
    );

    expect(calls[0]?.url).toBe(ITEM_URL);
    expect(calls[0]?.select).toContain('package');
    expect(item).toMatchObject({
      drive_id: DRIVE,
      item_id: 'item-1',
      file_name: 'Report.docx',
      size_bytes: 42,
      parent_path: '/Reports',
    });
  });

  it('resolves undefined when Graph answers that the item is gone', async () => {
    const { connector } = connector_over(() => {
      throw graph_error(404, 'itemNotFound', 'The resource could not be found.');
    });

    expect(
      await connector.fetch_item_by_id(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        'item-1',
      ),
    ).toBeUndefined();
  });

  it('resolves undefined for an itemNotFound code carried without a 404 status', async () => {
    const { connector } = connector_over(() => {
      throw Object.assign(new Error('gone'), { code: 'itemNotFound' });
    });

    expect(
      await connector.fetch_item_by_id(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        'item-1',
      ),
    ).toBeUndefined();
  });

  it('resolves undefined when Graph returns a record without an id', async () => {
    const { connector } = connector_over(() => ({ name: 'Report.docx' }));

    expect(
      await connector.fetch_item_by_id(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        'item-1',
      ),
    ).toBeUndefined();
  });

  it('reports a 403 as a refused library when the root site is readable', async () => {
    const { connector } = connector_over(({ url }) => {
      if (url === ROOT_SITE_CHECK) return { id: 'root' };
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(
      connector.fetch_item_by_id(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        'item-1',
      ),
    ).rejects.toMatchObject({ name: 'GraphAccessRefusedError', site_id: SITE, drive_id: DRIVE });
  });

  it('propagates a failure that is neither not-found nor an access refusal', async () => {
    const failure = graph_error(400, 'invalidRequest', 'Invalid request');
    const { connector } = connector_over(() => {
      throw failure;
    });

    await expect(
      connector.fetch_item_by_id(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        'item-1',
      ),
    ).rejects.toBe(failure);
  });
});
