import { describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError, type TeamsFilesFolderRef } from '@wisecom/atlas-types';
import {
  FILES_FOLDER_MAX_RECHECK_INTERVAL,
  is_files_folder_recheck_run,
  resolve_files_folder,
  runs_until_files_folder_recheck,
} from '@/services/backup/files-folder-resolver';
import { make_connector, make_scope, previous_shard } from './channel-backup-processor-harness';

const FOLDER: TeamsFilesFolderRef = { drive_id: 'drive-1', item_id: 'item-1' };
const MARKED = { ...previous_shard({}), files_folder_unavailable: true as const };
const KNOWN = { ...previous_shard({}), files_folder: FOLDER };

function refused() {
  return make_connector({ get_channel_files_folder: vi.fn(async () => 'unavailable' as const) });
}

describe('files folder recheck schedule', () => {
  it('looks the folder up again after 1, 2 and 4 runs, then every 8 runs', () => {
    const lookups = Array.from({ length: 40 }, (_, i) => i + 1).filter(is_files_folder_recheck_run);

    expect(lookups).toEqual([1, 2, 4, 8, 16, 24, 32, 40]);
  });

  it('never leaves more than the maximum interval between two lookups', () => {
    for (let run = 1; run <= 100; run++) {
      expect(runs_until_files_folder_recheck(run)).toBeLessThanOrEqual(
        FILES_FOLDER_MAX_RECHECK_INTERVAL,
      );
    }
  });
});

describe('resolve_files_folder', () => {
  it('stores a new 403 as the marker, counted as its first run, and warns', async () => {
    const warnings: string[] = [];

    const state = await resolve_files_folder(
      make_scope(refused()),
      'channel-1',
      { shard: undefined, refused_runs: undefined },
      warnings,
    );

    expect(state).toEqual({
      files_folder: undefined,
      files_folder_unavailable: true,
      refused_runs: 1,
    });
    expect(warnings).toEqual([
      'Channel channel-1: files folder not accessible (403); looked up again next run or on a --full run',
    ]);
  });

  it('looks up a marker stored before #897, which has no count on its cursor', async () => {
    const connector = make_connector({ get_channel_files_folder: vi.fn(async () => FOLDER) });

    const state = await resolve_files_folder(
      make_scope(connector),
      'channel-1',
      { shard: MARKED, refused_runs: undefined },
      [],
    );

    expect(connector.get_channel_files_folder).toHaveBeenCalledTimes(1);
    expect(state).toEqual({
      files_folder: FOLDER,
      files_folder_unavailable: undefined,
      refused_runs: undefined,
    });
  });

  it('reuses the marker without a lookup between rechecks, and says when the next one is', async () => {
    const connector = make_connector({ get_channel_files_folder: vi.fn() });
    const warnings: string[] = [];

    const state = await resolve_files_folder(
      make_scope(connector),
      'channel-1',
      { shard: MARKED, refused_runs: 8 },
      warnings,
    );

    expect(connector.get_channel_files_folder).not.toHaveBeenCalled();
    expect(state.refused_runs).toBe(9);
    expect(warnings).toEqual([
      'Channel channel-1: files folder not accessible (403); looked up again in 7 runs or on a --full run',
    ]);
  });

  it('looks up a marker on a --full run whatever its count', async () => {
    const connector = make_connector({ get_channel_files_folder: vi.fn(async () => FOLDER) });

    const state = await resolve_files_folder(
      make_scope(connector, undefined, true),
      'channel-1',
      { shard: MARKED, refused_runs: 8 },
      [],
    );

    expect(state.files_folder).toEqual(FOLDER);
    expect(state.refused_runs).toBeUndefined();
  });

  it('keeps a known folder when a --full lookup answers 403', async () => {
    const warnings: string[] = [];

    const state = await resolve_files_folder(
      make_scope(refused(), undefined, true),
      'channel-1',
      { shard: KNOWN, refused_runs: undefined },
      warnings,
    );

    expect(state).toEqual({
      files_folder: FOLDER,
      files_folder_unavailable: undefined,
      refused_runs: undefined,
    });
    expect(warnings).toEqual([
      'Channel channel-1: files folder not accessible (403); kept the folder an earlier run found',
    ]);
  });

  it('records no folder and no marker when Graph has none (404)', async () => {
    const warnings: string[] = [];

    const state = await resolve_files_folder(
      make_scope(make_connector()),
      'channel-1',
      { shard: undefined, refused_runs: undefined },
      warnings,
    );

    expect(state).toEqual({
      files_folder: undefined,
      files_folder_unavailable: undefined,
      refused_runs: undefined,
    });
    expect(warnings).toEqual([]);
  });

  it('keeps the marker and advances its count when a recheck lookup throws', async () => {
    const connector = make_connector({
      get_channel_files_folder: vi.fn(async () => {
        throw new Error('timeout');
      }),
    });
    const warnings: string[] = [];

    const state = await resolve_files_folder(
      make_scope(connector),
      'channel-1',
      { shard: MARKED, refused_runs: 1 },
      warnings,
    );

    expect(state).toEqual({
      files_folder: undefined,
      files_folder_unavailable: true,
      refused_runs: 2,
    });
    expect(warnings).toEqual([
      'Channel channel-1: files folder not resolved (timeout); kept the previous value',
    ]);
  });

  it('fails the channel when the lookup exhausts its retry budget', async () => {
    const connector = make_connector({
      get_channel_files_folder: vi.fn(async () => {
        throw new GraphUnavailableError('Graph unavailable', {
          retries: 12,
          elapsed_ms: 1_411_000,
        });
      }),
    });

    await expect(
      resolve_files_folder(
        make_scope(connector),
        'channel-1',
        { shard: MARKED, refused_runs: 1 },
        [],
      ),
    ).rejects.toBeInstanceOf(GraphUnavailableError);
  });

  it.each([1.5, -3, Number.NaN, 2 ** 60])(
    'looks the folder up now when the stored count %s is not a count',
    async (refused_runs) => {
      const connector = make_connector({ get_channel_files_folder: vi.fn(async () => FOLDER) });

      const state = await resolve_files_folder(
        make_scope(connector),
        'channel-1',
        { shard: MARKED, refused_runs },
        [],
      );

      expect(connector.get_channel_files_folder).toHaveBeenCalledTimes(1);
      expect(state.files_folder).toEqual(FOLDER);
    },
  );
});
