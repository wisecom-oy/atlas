/** Issue #1168: the app's own token tells a missing permission from a refusal of one mailbox. */
import { stub_graph_token } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-token';
import { describe, expect, it } from 'vitest';
import { create_graph_client } from '@/client/graph-client.factory';
import { client_holds_role } from '@/token/graph-token-roles';

const ROLES = ['Mail.Read', 'Mail.ReadWrite'];

describe('client_holds_role', () => {
  it('is true when the token holds one of the roles', async () => {
    const token = stub_graph_token('User.Read.All', 'Mail.ReadWrite');
    const client = create_graph_client({ getAccessToken: async () => token });

    expect(await client_holds_role(client, ROLES)).toBe(true);
  });

  it.each([
    ['holds other roles only', stub_graph_token('Mail.ReadBasic.All')],
    ['holds no role', stub_graph_token()],
    ['is not a JWT', 'opaque'],
    ['has a null payload', `x.${Buffer.from('null').toString('base64url')}.`],
    ['has a roles claim that is not a list', 'x.eyJyb2xlcyI6Ik1haWwuUmVhZCJ9.'],
  ])('is false when the token %s', async (_case, token) => {
    const client = create_graph_client({ getAccessToken: async () => token });

    expect(await client_holds_role(client, ROLES)).toBe(false);
  });

  it('is false when no token can be had', async () => {
    const client = create_graph_client({
      getAccessToken: () => Promise.reject(new Error('no token')),
    });

    expect(await client_holds_role(client, ROLES)).toBe(false);
  });

  it('is false for a client this package did not create', async () => {
    expect(await client_holds_role({}, ROLES)).toBe(false);
  });
});
