import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import type { ChannelRef, TeamRef, TeamsMessageLocator } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphTeamsConnector } from '@/adapters/graph-teams-connector.adapter';

const TENANT = 'tenant-ref-1';
const TEAM: TeamRef = { tenant_id: TENANT, team_id: 'team-ref-2' };
const CHANNEL: ChannelRef = { ...TEAM, channel_id: 'channel-ref-3' };
const LOCATOR: TeamsMessageLocator = { ...CHANNEL, root_id: 'root-4', reply_id: 'reply-5' };
const TEAM_PATH = '/teams/team-ref-2';
const CHANNEL_PATH = `${TEAM_PATH}/channels/channel-ref-3`;
const MESSAGE_PATH = `${CHANNEL_PATH}/messages/root-4`;

interface RefCase {
  readonly name: string;
  readonly call: (connector: GraphTeamsConnector) => Promise<unknown>;
  readonly path: string;
}

const CASES: readonly RefCase[] = [
  { name: 'get_team', call: (c) => c.get_team(TEAM), path: TEAM_PATH },
  {
    name: 'list_team_members',
    call: (c) => c.list_team_members(TEAM),
    path: `${TEAM_PATH}/members?$top=999`,
  },
  { name: 'list_channels', call: (c) => c.list_channels(TEAM), path: `${TEAM_PATH}/channels` },
  {
    name: 'channel_exists',
    call: (c) => c.channel_exists(CHANNEL),
    path: `${CHANNEL_PATH}?$select=id`,
  },
  {
    name: 'list_channel_members',
    call: (c) => c.list_channel_members(CHANNEL),
    path: `${CHANNEL_PATH}/members?$top=999`,
  },
  {
    name: 'list_channel_tabs',
    call: (c) => c.list_channel_tabs(CHANNEL),
    path: `${CHANNEL_PATH}/tabs?$expand=teamsApp`,
  },
  {
    name: 'list_channel_shared_teams',
    call: (c) => c.list_channel_shared_teams(CHANNEL),
    path: `${CHANNEL_PATH}/sharedWithTeams`,
  },
  {
    name: 'get_channel_files_folder',
    call: (c) => c.get_channel_files_folder(CHANNEL),
    path: `${CHANNEL_PATH}/filesFolder`,
  },
  {
    name: 'fetch_message_delta_page',
    call: (c) => c.fetch_message_delta_page(CHANNEL, undefined),
    path: `${CHANNEL_PATH}/messages/delta?$top=50&$expand=replies`,
  },
  {
    name: 'list_channel_messages_page',
    call: (c) => c.list_channel_messages_page(CHANNEL, undefined),
    path: `${CHANNEL_PATH}/messages?$top=50&$expand=replies`,
  },
  {
    name: 'get_channel_message',
    call: (c) => c.get_channel_message(CHANNEL, 'root-4'),
    path: MESSAGE_PATH,
  },
  {
    name: 'list_replies',
    call: (c) => c.list_replies(CHANNEL, 'root-4'),
    path: `${MESSAGE_PATH}/replies?$top=50`,
  },
  {
    name: 'list_hosted_contents',
    call: (c) => c.list_hosted_contents(LOCATOR),
    path: `${MESSAGE_PATH}/replies/reply-5/hostedContents`,
  },
  {
    name: 'download_hosted_content',
    call: (c) => c.download_hosted_content(LOCATOR, 'hosted-6'),
    path: `${MESSAGE_PATH}/replies/reply-5/hostedContents/hosted-6/$value`,
  },
];

/** Answers a `$value` download with empty bytes and every other read with an empty last page. */
function answer(call: GraphCall): unknown {
  if (call.url.endsWith('/$value')) return new Response(new Uint8Array(0));
  return { id: 'root-4', value: [], '@odata.deltaLink': 'delta-token' };
}

describe('GraphTeamsConnector refs', () => {
  it.each(CASES)('$name addresses the team and channel of its ref', async ({ call, path }) => {
    const stub = stub_graph_client(answer);

    await call(new GraphTeamsConnector(stub.client as unknown as Client));

    expect(stub.calls.map((request) => request.url)).toEqual([path]);
  });

  it.each(CASES)('$name never puts the tenant in the request path', async ({ call }) => {
    const stub = stub_graph_client(answer);

    await call(new GraphTeamsConnector(stub.client as unknown as Client));

    expect(stub.calls.map((request) => request.url).join('\n')).not.toContain(TENANT);
  });
});
