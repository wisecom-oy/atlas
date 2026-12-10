import { describe, it, expect, vi } from 'vitest';
import type { Container } from 'inversify';
import { TEAMS_SAVE_USE_CASE_TOKEN, type TeamsSaveResult } from '@wisecom/atlas-types';
import { create_teams_api } from '@/namespaces/teams-api.factory';

const RESULT: TeamsSaveResult = {
  snapshot_id: 'teams-snap-2000-bbbbbb',
  channels_saved: 2,
  messages_saved: 3,
  images_inlined: 0,
  hosted_files: 0,
  hosted_missing: [],
  incomplete_channel_ids: ['channel-2'],
  errors: [],
  output_path: 'out.zip',
  total_bytes: 10,
  interrupted: false,
};

describe('atlas.teams.save', () => {
  it('returns the channels the backup captured incompletely in camelCase', async () => {
    const save = { save_snapshot: vi.fn(async () => RESULT) };
    const container = {
      get: (token: symbol) => (token === TEAMS_SAVE_USE_CASE_TOKEN ? save : {}),
    } as unknown as Container;

    const result = await create_teams_api('tenant-1', container).save('team-1', {
      snapshotId: RESULT.snapshot_id,
      outputPath: 'out.zip',
    });

    expect(result.incompleteChannelIds).toEqual(['channel-2']);
    expect(result.channelsSaved).toBe(2);
  });
});
