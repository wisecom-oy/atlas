/**
 * Issue #1168: a 403 for one mailbox was reported as a missing tenant permission even when the app
 * holds the permission, as when an Exchange application access policy leaves the mailbox out.
 */
import 'reflect-metadata';
import type { Client } from '@microsoft/microsoft-graph-client';
import { create_graph_client } from '@wisecom/atlas-m365-graph';
import {
  graph_error_response,
  queued_graph_fetch,
} from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { stub_graph_token } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-token';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphMailboxConnector } from '@/adapters/graph-mailbox-connector.adapter';
import { GraphRestoreConnector } from '@/adapters/graph-restore-connector.adapter';

const OWNER = 'user@example.com';

/** A client whose token carries `roles`, over a Graph that answers with `responses`. */
function client_with(roles: string[], ...responses: Response[]): Client {
  vi.stubGlobal('fetch', queued_graph_fetch(...responses).fetch);
  const token = stub_graph_token(...roles);
  return create_graph_client({ getAccessToken: async () => token });
}

function connector_with(roles: string[], ...responses: Response[]): GraphMailboxConnector {
  return new GraphMailboxConnector(client_with(roles, ...responses));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GraphMailboxConnector on a mailbox Graph refuses (issue #1168)', () => {
  it.each(['Mail.Read', 'Mail.ReadWrite'])(
    'reports the mailbox as refused when the token holds %s',
    async (role) => {
      const connector = connector_with([role], graph_error_response(403, 'ErrorAccessDenied'));

      await expect(
        connector.list_mail_folders({ tenant_id: 't', mailbox_id: OWNER }),
      ).rejects.toMatchObject({
        code: 'ATLAS_ACCESS_REFUSED',
        reason: 'access_refused',
        owner_id: OWNER,
        status_code: 403,
        graph_code: 'ErrorAccessDenied',
      });
    },
  );

  it('still reports a missing permission when the token does not hold it', async () => {
    const connector = connector_with(
      ['Calendars.Read'],
      graph_error_response(403, 'ErrorAccessDenied'),
    );

    await expect(
      connector.list_mail_folders({ tenant_id: 't', mailbox_id: OWNER }),
    ).rejects.toMatchObject({ name: 'MissingGraphPermissionsError', code: 'ATLAS_AUTH_DENIED' });
  });
});

describe('GraphRestoreConnector on a mailbox Graph refuses (issue #1168)', () => {
  const TARGET = { tenant_id: 't', mailbox_id: OWNER };

  function restore_connector(role: string): GraphRestoreConnector {
    return new GraphRestoreConnector(
      client_with([role], graph_error_response(403, 'ErrorAccessDenied')),
    );
  }

  it('reports the mailbox as refused when the restore root cannot be created', async () => {
    await expect(
      restore_connector('Mail.ReadWrite').create_mail_folder(TARGET, 'Restore'),
    ).rejects.toMatchObject({ code: 'ATLAS_ACCESS_REFUSED', owner_id: OWNER });
  });

  it('reports the mailbox as refused when the destination cannot be looked up', async () => {
    await expect(
      restore_connector('Mail.ReadWrite').find_child_mail_folder(TARGET, 'Restore'),
    ).rejects.toMatchObject({ code: 'ATLAS_ACCESS_REFUSED', owner_id: OWNER });
  });

  it('still reports a missing permission when the token may only read mail', async () => {
    await expect(
      restore_connector('Mail.Read').create_mail_folder(TARGET, 'Restore'),
    ).rejects.toMatchObject({ code: 'ATLAS_AUTH_DENIED' });
  });
});
