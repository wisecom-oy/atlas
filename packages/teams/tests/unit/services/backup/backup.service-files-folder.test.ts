import { describe, expect, it, vi } from 'vitest';
import type { TeamsFilesFolderRef } from '@wisecom/atlas-types';
import {
  CHANNEL,
  TEAM,
  TENANT,
  build_env,
  latest_shard,
  stored_cursor,
  type Env,
} from './backup.service-storage-harness';

const FOLDER: TeamsFilesFolderRef = { drive_id: 'drive-1', item_id: 'item-1' };

/** A lookup that answers each run from the list in turn, and from its last entry after that. */
function lookup_answers(...answers: Array<TeamsFilesFolderRef | 'unavailable'>) {
  let call = 0;
  return vi.fn(async () => answers[Math.min(call++, answers.length - 1)]);
}

async function shard_key(env: Env): Promise<string | undefined> {
  const { index } = await env.indexes.find_latest_readable(env.harness.ctx, TEAM);
  return index?.channels[0]?.shard_key;
}

describe('files folder refused with 403 over several runs (#897)', () => {
  it('heals a refusal on the next incremental run, without --full', async () => {
    const get_channel_files_folder = lookup_answers('unavailable', FOLDER);
    const env = build_env(CHANNEL, { get_channel_files_folder });

    await env.service.backup_team(TENANT, TEAM);
    expect((await latest_shard(env)).files_folder_unavailable).toBe(true);
    expect((await stored_cursor(env))?.files_folder_refused_runs).toBe(1);

    await env.service.backup_team(TENANT, TEAM);

    const shard = await latest_shard(env);
    expect(get_channel_files_folder).toHaveBeenCalledTimes(2);
    expect(shard.files_folder).toEqual(FOLDER);
    expect(shard.files_folder_unavailable).toBeUndefined();
    expect((await stored_cursor(env))?.files_folder_refused_runs).toBeUndefined();
  });

  it('backs off a lookup Graph keeps refusing, and warns on every run', async () => {
    const get_channel_files_folder = lookup_answers('unavailable');
    const env = build_env(CHANNEL, { get_channel_files_folder });

    const lookups: number[] = [];
    const warned: boolean[] = [];
    for (let run = 1; run <= 17; run++) {
      const before = get_channel_files_folder.mock.calls.length;
      const result = await env.service.backup_team(TENANT, TEAM);
      if (get_channel_files_folder.mock.calls.length > before) lookups.push(run);
      warned.push(result.summary.warnings.some((w) => w.includes('files folder not accessible')));
    }

    expect(lookups).toEqual([1, 2, 4, 8, 16]);
    expect(warned.every(Boolean)).toBe(true);
    expect((await stored_cursor(env))?.files_folder_refused_runs).toBe(17);
  });

  it('writes no new shard on a run that only reuses the marker', async () => {
    const env = build_env(CHANNEL, { get_channel_files_folder: lookup_answers('unavailable') });
    await env.service.backup_team(TENANT, TEAM);
    await env.service.backup_team(TENANT, TEAM);
    const key = await shard_key(env);

    const result = await env.service.backup_team(TENANT, TEAM);

    expect(result.snapshot).toBeUndefined();
    expect(await shard_key(env)).toBe(key);
    expect((await stored_cursor(env))?.files_folder_refused_runs).toBe(3);
  });

  it('keeps a folder an earlier run found when a --full run is refused', async () => {
    const env = build_env(CHANNEL, {
      get_channel_files_folder: lookup_answers(FOLDER, 'unavailable'),
    });
    await env.service.backup_team(TENANT, TEAM);

    const result = await env.service.backup_team(TENANT, TEAM, { force_full: true });

    const shard = await latest_shard(env);
    expect(shard.files_folder).toEqual(FOLDER);
    expect(shard.files_folder_unavailable).toBeUndefined();
    expect(result.summary.warnings).toContain(
      'Channel channel-1: files folder not accessible (403); kept the folder an earlier run found',
    );
  });
});
