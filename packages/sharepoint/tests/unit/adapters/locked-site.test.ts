/**
 * Issue #1168: SharePoint answers 423 for a whole site that is locked or archived, and that reached
 * the caller as an untyped Graph error.
 */
import 'reflect-metadata';
import { create_graph_client } from '@wisecom/atlas-m365-graph';
import {
  graph_error_response,
  queued_graph_fetch,
} from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { stub_graph_token } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-token';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

const OWNER = 'contoso.sharepoint.com,site,web';

/** A connector whose token carries `roles`, over a Graph that answers with `responses`. */
function connector_with(roles: string[], ...responses: Response[]): GraphSharePointConnector {
  vi.stubGlobal('fetch', queued_graph_fetch(...responses).fetch);
  const token = stub_graph_token(...roles);
  return new GraphSharePointConnector(create_graph_client({ getAccessToken: async () => token }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const SITE = { tenant_id: 't', owner_id: OWNER };
const LIBRARY = { ...SITE, drive_id: 'drive-1' };

function locked(): Response {
  return graph_error_response(423, 'resourceLocked');
}

describe('GraphSharePointConnector on a locked or archived site (issue #1168)', () => {
  it('names the site when it is resolved', async () => {
    await expect(
      connector_with([], locked()).resolve_site({ tenant_id: 't', site_url_or_id: OWNER }),
    ).rejects.toMatchObject({
      code: 'ATLAS_ACCESS_REFUSED',
      reason: 'locked_or_archived',
      site_id: OWNER,
      status_code: 423,
      graph_code: 'resourceLocked',
      message: expect.stringContaining('locked or archived'),
    });
  });

  it('names the site when its libraries are listed', async () => {
    await expect(connector_with([], locked()).list_document_libraries(SITE)).rejects.toMatchObject({
      reason: 'locked_or_archived',
      site_id: OWNER,
    });
  });

  it('names the library when its changes are read', async () => {
    await expect(connector_with([], locked()).fetch_delta(LIBRARY)).rejects.toMatchObject({
      reason: 'locked_or_archived',
      drive_id: 'drive-1',
    });
  });

  it('leaves a 423 on one item the failure of that item', async () => {
    await expect(
      connector_with([], locked()).fetch_item_by_id(LIBRARY, 'item-1'),
    ).rejects.toMatchObject({ statusCode: 423, code: 'resourceLocked' });
  });
});
