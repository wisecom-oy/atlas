/**
 * Issue #1168: a 403 for one OneDrive was reported as a missing tenant permission even when the app
 * holds the permission. A 423 on a whole drive was reported as Graph being unavailable.
 */
import 'reflect-metadata';
import { create_graph_client } from '@wisecom/atlas-m365-graph';
import {
  graph_error_response,
  queued_graph_fetch,
} from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { stub_graph_token } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-token';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphOneDriveConnector } from '@/adapters/graph-onedrive-connector.adapter';

const OWNER = 'user@example.com';

/** A connector whose token carries `roles`, over a Graph that answers with `responses`. */
function connector_with(roles: string[], ...responses: Response[]): GraphOneDriveConnector {
  vi.stubGlobal('fetch', queued_graph_fetch(...responses).fetch);
  const token = stub_graph_token(...roles);
  return new GraphOneDriveConnector(create_graph_client({ getAccessToken: async () => token }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const DRIVE = { tenant_id: 't', owner_id: OWNER, drive_id: 'drive-1' };

describe('GraphOneDriveConnector on a drive Graph refuses (issue #1168)', () => {
  it.each(['Files.Read.All', 'Files.ReadWrite.All', 'Sites.Read.All', 'Sites.ReadWrite.All'])(
    'reports the owner as refused when the token holds %s',
    async (role) => {
      const connector = connector_with([role], graph_error_response(403, 'accessDenied'));

      const failure = await connector
        .list_drives({ tenant_id: 't', owner_id: OWNER })
        .catch((err: unknown) => err);

      expect(failure).toMatchObject({
        code: 'ATLAS_ACCESS_REFUSED',
        reason: 'access_refused',
        owner_id: OWNER,
        status_code: 403,
      });
      expect((failure as Error).message).not.toContain('root site');
    },
  );

  it('still reports a missing permission when the token holds no file permission', async () => {
    const connector = connector_with(['Mail.Read'], graph_error_response(403, 'accessDenied'));

    const failure = await connector
      .list_drives({ tenant_id: 't', owner_id: OWNER })
      .catch((err: unknown) => err);

    expect(failure).toMatchObject({ code: 'ATLAS_AUTH_DENIED', status_code: 403 });
    expect((failure as Error).message).not.toContain('root site');
  });

  it('reports a 423 on the drive listing as locked or archived, after one request', async () => {
    const connector = connector_with([], graph_error_response(423, 'resourceLocked'));

    await expect(connector.list_drives({ tenant_id: 't', owner_id: OWNER })).rejects.toMatchObject({
      code: 'ATLAS_ACCESS_REFUSED',
      reason: 'locked_or_archived',
      owner_id: OWNER,
      status_code: 423,
      message: expect.stringContaining('locked or archived'),
    });
  });

  it('reports a 423 on the change listing of a drive the same way', async () => {
    const connector = connector_with([], graph_error_response(423, 'resourceLocked'));

    await expect(connector.fetch_delta(DRIVE)).rejects.toMatchObject({
      reason: 'locked_or_archived',
      drive_id: 'drive-1',
    });
  });
});
