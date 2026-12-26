/**
 * Issue #1168: a 403 for one mailbox was reported as a missing tenant permission even when the app
 * holds the permission, as when an Exchange application access policy leaves the mailbox out.
 */
import 'reflect-metadata';
import { create_graph_client } from '@wisecom/atlas-m365-graph';
import {
  graph_error_response,
  queued_graph_fetch,
} from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { stub_graph_token } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-token';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphContactsConnector } from '@/adapters/graph-contacts-connector.adapter';

const OWNER = 'user@example.com';

/** A connector whose token carries `roles`, over a Graph that answers with `responses`. */
function connector_with(roles: string[], ...responses: Response[]): GraphContactsConnector {
  vi.stubGlobal('fetch', queued_graph_fetch(...responses).fetch);
  const token = stub_graph_token(...roles);
  return new GraphContactsConnector(create_graph_client({ getAccessToken: async () => token }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GraphContactsConnector on a mailbox Graph refuses (issue #1168)', () => {
  it.each(['Contacts.Read', 'Contacts.ReadWrite'])(
    'reports the mailbox as refused when the token holds %s',
    async (role) => {
      const connector = connector_with([role], graph_error_response(403, 'ErrorAccessDenied'));

      await expect(
        connector.list_contact_folders({ tenant_id: 't', mailbox_id: OWNER }),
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
    const connector = connector_with(['Mail.Read'], graph_error_response(403, 'ErrorAccessDenied'));

    await expect(
      connector.list_contact_folders({ tenant_id: 't', mailbox_id: OWNER }),
    ).rejects.toMatchObject({ name: 'MissingGraphPermissionsError', code: 'ATLAS_AUTH_DENIED' });
  });
});
