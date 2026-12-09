import { describe, expect, it } from 'vitest';
import type { TeamsGraphResource } from '@wisecom/atlas-types';
import {
  stub_teams_connector,
  type TeamsConnectorCall,
} from '@wisecom/atlas-types/testing/teams/stub-teams-connector';
import { build_env, TEAM, TENANT } from './backup.service-storage-harness';
import { hosted_body, message } from './thread-store-harness';

const LISTED = {
  id: 'channel-1',
  displayName: 'Shared',
  membershipType: 'shared',
  email: 'shared@example.invalid',
} as TeamsGraphResource;
const UNLISTED = { id: 'channel-2', displayName: 'Later unlisted' } as TeamsGraphResource;
const ROOT = message('m1', { body: { contentType: 'html', content: hosted_body('m1', 'h1') } });

/** Every connector method a team backup can call. */
const BACKUP_METHODS: readonly TeamsConnectorCall['method'][] = [
  'get_team',
  'list_team_members',
  'list_channels',
  'channel_exists',
  'list_channel_members',
  'list_channel_tabs',
  'get_channel_files_folder',
  'list_channel_shared_teams',
  'fetch_message_delta_page',
  'list_channel_messages_page',
  'get_channel_message',
  'list_replies',
  'list_hosted_contents',
  'download_hosted_content',
];

const TEAM_METHODS = new Set(['get_team', 'list_team_members', 'list_channels']);
const MESSAGE_METHODS = new Set([
  'get_channel_message',
  'list_replies',
  'list_hosted_contents',
  'download_hosted_content',
]);

/**
 * Where a call must be addressed: the backed-up tenant and team, one of the team's channels for a
 * channel call, and the root for a message call.
 */
function expected_address(method: TeamsConnectorCall['method']): TeamsConnectorCall {
  return {
    method,
    tenant_id: TENANT,
    team_id: TEAM,
    ...(TEAM_METHODS.has(method) ? {} : { channel_id: expect.stringMatching(/^channel-[12]$/) }),
    ...(MESSAGE_METHODS.has(method) ? { root_id: ROOT.id } : {}),
  };
}

describe('TeamsBackupService connector refs', () => {
  it('addresses every connector call to the backed-up tenant, team and channel', async () => {
    const stub = stub_teams_connector({
      team: { id: TEAM, displayName: 'Team' },
      channels: [LISTED, UNLISTED],
      existing_channel_ids: [UNLISTED.id],
      roots: [ROOT],
      replies: [message('r1', { replyToId: 'm1' })],
      hosted: {},
    });
    const env = build_env(LISTED, stub.connector);

    await env.service.backup_team(TENANT, TEAM);
    stub.graph.channels = [LISTED];
    stub.graph.delta_roots = [];
    stub.graph.hosted = { h1: { bytes: Buffer.from('image'), content_type: 'image/png' } };
    await env.service.backup_team(TENANT, TEAM);

    expect(new Set(stub.calls.map((call) => call.method))).toEqual(new Set(BACKUP_METHODS));
    for (const call of stub.calls) {
      expect(call).toEqual(expected_address(call.method));
    }
    expect(stub.calls.filter((call) => call.method === 'channel_exists')).toEqual([
      { method: 'channel_exists', tenant_id: TENANT, team_id: TEAM, channel_id: UNLISTED.id },
    ]);
  });
});
