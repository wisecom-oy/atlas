import { describe, expect, it, vi } from 'vitest';
import {
  graph_error,
  stub_graph_client,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

const SITE = 'contoso.sharepoint.com,site-guid,web-guid';
const DRIVE = 'drive-1';
const ROOT_DELTA = `/drives/${DRIVE}/root/delta`;
/** A cursor issued after `package` and `shared` joined the selection, so it is reused as-is. */
const CURRENT_CURSOR = `https://graph.microsoft.com/v1.0/drives/${DRIVE}/root/delta?$select=id,package,shared&token=t1`;
const PAGE_2 = `https://graph.microsoft.com/v1.0/drives/${DRIVE}/root/delta?token=p2`;
const NEXT_CURSOR = `https://graph.microsoft.com/v1.0/drives/${DRIVE}/root/delta?$select=id,package,shared&token=t2`;

/** What Graph answers a delta token it no longer honours: HTTP 410 with code and prose differing. */
const RESYNC_REQUIRED = graph_error(
  410,
  'resyncRequired',
  "Resync required. Replace any local items with the server's version (including deletes).",
);

function file(id: string, name: string): Record<string, unknown> {
  return { id, name, size: 10, file: {}, parentReference: { path: `/drives/${DRIVE}/root:` } };
}

function connector_over(route: Parameters<typeof stub_graph_client>[0]): {
  connector: GraphSharePointConnector;
  calls: ReturnType<typeof stub_graph_client>['calls'];
} {
  const { client, calls } = stub_graph_client(route);
  return { connector: new GraphSharePointConnector(client as never), calls };
}

describe('GraphSharePointConnector.fetch_delta', () => {
  it('follows nextLink pages from the stored cursor and keeps the final deltaLink', async () => {
    const { connector, calls } = connector_over(({ url }) =>
      url === CURRENT_CURSOR
        ? { value: [file('a', 'a.txt'), { name: 'no id, skipped' }], '@odata.nextLink': PAGE_2 }
        : { value: [file('b', 'b.txt')], '@odata.deltaLink': NEXT_CURSOR },
    );

    const result = await connector.fetch_delta(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      CURRENT_CURSOR,
    );

    expect(calls.map((call) => call.url)).toEqual([CURRENT_CURSOR, PAGE_2]);
    expect(result.items.map((item) => item.item_id)).toEqual(['a', 'b']);
    expect(result.delta_link).toBe(NEXT_CURSOR);
    expect(result.reset_detected).toBe(false);
  });

  it('keeps only the last row of an item the round lists more than once (#1143)', async () => {
    const { connector } = connector_over(({ url }) =>
      url === CURRENT_CURSOR
        ? {
            value: [
              file('a', 'old.txt'),
              { ...file('b', 'b.txt'), deleted: {} },
              file('c', 'c.txt'),
            ],
            '@odata.nextLink': PAGE_2,
          }
        : {
            value: [file('b', 'b.txt'), file('a', 'new.txt')],
            '@odata.deltaLink': NEXT_CURSOR,
          },
    );

    const { items } = await connector.fetch_delta(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      CURRENT_CURSOR,
    );

    expect(items.map(({ item_id, file_name, deleted }) => [item_id, file_name, deleted])).toEqual([
      ['c', 'c.txt', false],
      ['b', 'b.txt', false],
      ['a', 'new.txt', false],
    ]);
  });

  it('refuses a listing whose last page carries neither a nextLink nor a deltaLink (#852)', async () => {
    const { connector, calls } = connector_over(({ url }) =>
      url === CURRENT_CURSOR
        ? { value: [file('a', 'a.txt')], '@odata.nextLink': PAGE_2 }
        : { value: [file('b', 'b.txt')] },
    );

    await expect(
      connector.fetch_delta(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        CURRENT_CURSOR,
      ),
    ).rejects.toThrow(`Graph ended the delta listing of library ${DRIVE} without a delta link`);
    expect(calls.map((call) => call.url)).toEqual([CURRENT_CURSOR, PAGE_2]);
  });

  it('refuses a full enumeration that ends without a deltaLink, rather than re-reading (#852)', async () => {
    const { connector, calls } = connector_over(() => ({ value: [file('a', 'a.txt')] }));

    await expect(
      connector.fetch_delta({ tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE }),
    ).rejects.toThrow(/without a delta link/);
    expect(calls.map((call) => call.url)).toEqual([ROOT_DELTA]);
  });

  it('skips items Graph returns without a usable id, and warns how many', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { connector } = connector_over(({ url }) =>
      url === CURRENT_CURSOR
        ? { value: [{ name: 'no id' }, file('a', 'a.txt')], '@odata.nextLink': PAGE_2 }
        : { value: [{ ...file('', 'empty id') }], '@odata.deltaLink': NEXT_CURSOR },
    );

    const result = await connector.fetch_delta(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      CURRENT_CURSOR,
    );

    expect(result.items.map((item) => item.item_id)).toEqual(['a']);
    expect(warn).toHaveBeenCalledWith(
      `Skipped 2 item(s) in drive ${DRIVE} that Graph returned without an id`,
    );
    warn.mockRestore();
  });

  it('enumerates from the library root with the field selection when there is no cursor', async () => {
    const { connector, calls } = connector_over(() => ({
      value: [],
      '@odata.deltaLink': NEXT_CURSOR,
    }));

    const result = await connector.fetch_delta({
      tenant_id: 'tenant',
      owner_id: SITE,
      drive_id: DRIVE,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(ROOT_DELTA);
    expect(calls[0]?.select).toContain('package');
    expect(result.reset_detected).toBe(false);
  });

  it('re-enumerates and reports a reset when Graph rejects the delta token', async () => {
    const { connector, calls } = connector_over(({ url }) => {
      if (url === CURRENT_CURSOR) throw RESYNC_REQUIRED;
      return { value: [file('a', 'a.txt')], '@odata.deltaLink': NEXT_CURSOR };
    });

    const result = await connector.fetch_delta(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      CURRENT_CURSOR,
    );

    expect(calls.map((call) => call.url)).toEqual([CURRENT_CURSOR, ROOT_DELTA]);
    expect(result.reset_detected).toBe(true);
    expect(result.items.map((item) => item.item_id)).toEqual(['a']);
  });

  it('starts fresh and reports a reset for a cursor that predates the package facet', async () => {
    const stale = `https://graph.microsoft.com/v1.0/drives/${DRIVE}/root/delta?token=old`;
    const { connector, calls } = connector_over(() => ({
      value: [],
      '@odata.deltaLink': NEXT_CURSOR,
    }));

    const result = await connector.fetch_delta(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      stale,
    );

    expect(calls.map((call) => call.url)).toEqual([ROOT_DELTA]);
    expect(result.reset_detected).toBe(true);
  });

  it('enumerates afresh without a reset for a cursor that predates the shared facet', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const before_sharing = `https://graph.microsoft.com/v1.0/drives/${DRIVE}/root/delta?$select=id,package&token=old`;
    const { connector, calls } = connector_over(() => ({
      value: [file('a', 'a.txt')],
      '@odata.deltaLink': NEXT_CURSOR,
    }));

    const result = await connector.fetch_delta(
      { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
      before_sharing,
    );

    expect(calls.map((call) => call.url)).toEqual([ROOT_DELTA]);
    expect(result.reset_detected).toBe(false);
    expect(result.full_enumeration).toBe(true);
    expect(result.delta_link).toBe(NEXT_CURSOR);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('predates sharing capture'));
    warn.mockRestore();
  });

  it('reports a 403 as the missing permission when the root site is refused too, without re-enumerating', async () => {
    const { connector, calls } = connector_over(() => {
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(
      connector.fetch_delta(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        CURRENT_CURSOR,
      ),
    ).rejects.toMatchObject({
      name: 'MissingGraphPermissionsError',
      code: 'ATLAS_AUTH_DENIED',
    });
    expect(calls.map((call) => call.url)).toEqual([CURRENT_CURSOR, '/sites/root?$select=id']);
  });

  it('reports a 403 as a refused site when the root site is readable (issue #772)', async () => {
    const { connector } = connector_over(({ url }) => {
      if (url === '/sites/root?$select=id') return { id: 'root' };
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(
      connector.fetch_delta(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        CURRENT_CURSOR,
      ),
    ).rejects.toMatchObject({
      name: 'GraphAccessRefusedError',
      code: 'ATLAS_ACCESS_REFUSED',
      site_id: SITE,
      drive_id: DRIVE,
      reason: 'access_refused',
    });
  });

  it('classifies a 403 on the full read after an expired cursor the same way', async () => {
    const { connector, calls } = connector_over(({ url }) => {
      if (url === CURRENT_CURSOR) throw RESYNC_REQUIRED;
      if (url === '/sites/root?$select=id') return { id: 'root' };
      throw graph_error(403, 'accessDenied', 'Access denied');
    });

    await expect(
      connector.fetch_delta(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        CURRENT_CURSOR,
      ),
    ).rejects.toMatchObject({ name: 'GraphAccessRefusedError', site_id: SITE, drive_id: DRIVE });
    expect(calls.map((call) => call.url)).toEqual([
      CURRENT_CURSOR,
      ROOT_DELTA,
      '/sites/root?$select=id',
    ]);
  });

  it('propagates a non-403 failure of the full read after an expired cursor', async () => {
    const failure = graph_error(400, 'invalidRequest', 'Invalid request');
    const { connector, calls } = connector_over(({ url }) => {
      if (url === CURRENT_CURSOR) throw RESYNC_REQUIRED;
      throw failure;
    });

    await expect(
      connector.fetch_delta(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        CURRENT_CURSOR,
      ),
    ).rejects.toBe(failure);
    expect(calls.map((call) => call.url)).toEqual([CURRENT_CURSOR, ROOT_DELTA]);
  });

  it('propagates an unrelated failure instead of treating it as a reset', async () => {
    const { connector, calls } = connector_over(() => {
      throw graph_error(400, 'invalidRequest', 'Invalid request');
    });

    await expect(
      connector.fetch_delta(
        { tenant_id: 'tenant', owner_id: SITE, drive_id: DRIVE },
        CURRENT_CURSOR,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(calls).toHaveLength(1);
  });
});

describe('GraphSharePointConnector.resolve_site', () => {
  it('resolves a site URL through the hostname:/path reference Graph expects', async () => {
    const { connector, calls } = connector_over(() => ({
      id: SITE,
      webUrl: 'https://contoso.sharepoint.com/sites/Example',
      displayName: 'Example',
    }));

    const site = await connector.resolve_site({
      tenant_id: 'tenant',
      site_url_or_id: 'https://contoso.sharepoint.com/sites/Example',
    });

    expect(calls[0]?.url).toBe(
      '/sites/contoso.sharepoint.com:/sites/Example?$select=id,webUrl,displayName',
    );
    expect(site).toEqual({
      site_id: 'site-guid,web-guid',
      site_url: 'https://contoso.sharepoint.com/sites/Example',
      display_name: 'Example',
      kind: 'site',
    });
  });

  it('fails rather than returning a site without an id', async () => {
    const { connector } = connector_over(() => ({ webUrl: 'https://contoso.sharepoint.com' }));

    await expect(
      connector.resolve_site({ tenant_id: 'tenant', site_url_or_id: 'contoso.sharepoint.com' }),
    ).rejects.toThrow('Failed to resolve SharePoint site: contoso.sharepoint.com');
  });
});
