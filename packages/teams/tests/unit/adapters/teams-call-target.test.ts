import { describe, expect, it } from 'vitest';
import {
  channel_id_of_call,
  team_id_of_call,
  tenant_id_of_call,
} from '@/adapters/teams-call-target';

describe('tenant_id_of_call, team_id_of_call and channel_id_of_call', () => {
  it('reads the tenant and team from a team ref', () => {
    const args = [{ tenant_id: 'tenant', team_id: 'team-1' }];

    expect(tenant_id_of_call(args)).toBe('tenant');
    expect(team_id_of_call(args)).toBe('team-1');
    expect(channel_id_of_call(args)).toBeUndefined();
  });

  it('reads the tenant, team and channel from a channel ref followed by a url', () => {
    const args = [{ tenant_id: 'tenant', team_id: 'team-1', channel_id: 'chan-1' }, 'next-link'];

    expect(tenant_id_of_call(args)).toBe('tenant');
    expect(team_id_of_call(args)).toBe('team-1');
    expect(channel_id_of_call(args)).toBe('chan-1');
  });

  it('reads the channel from a message locator when a hosted content id follows it', () => {
    const locator = { tenant_id: 'tenant', team_id: 'team-1', channel_id: 'chan-1', root_id: 'm' };
    const args = [locator, 'hosted-1'];

    expect(team_id_of_call(args)).toBe('team-1');
    expect(channel_id_of_call(args)).toBe('chan-1');
  });

  it('reads the tenant id itself from list_teams, which names no team or channel', () => {
    const args = ['tenant'];

    expect(tenant_id_of_call(args)).toBe('tenant');
    expect(team_id_of_call(args)).toBeUndefined();
    expect(channel_id_of_call(args)).toBeUndefined();
  });

  it('returns undefined when the first argument is not a ref', () => {
    expect(tenant_id_of_call([42])).toBeUndefined();
    expect(team_id_of_call([null])).toBeUndefined();
    expect(channel_id_of_call([{ channel_id: 7 }])).toBeUndefined();
  });
});
