import { describe, expect, it, vi } from 'vitest';
import type { TeamsSnapshotIndex, TenantContextFactory } from '@wisecom/atlas-types';
import { TeamsSaveService } from '@/services/save/save.service';
import { collecting_writable } from '../save/save-service-harness';
import {
  build_env,
  CHANNEL,
  CHANNEL_ID,
  latest_shard,
  root,
  TEAM,
  TENANT,
  type Env,
} from './backup.service-storage-harness';
import { message } from './thread-store-harness';

/** Where Ctrl+C lands in a two-page channel read, after the first page was applied. */
type StopPoint = 'second page request' | 'second page replies';

/** A channel of two one-message pages whose read Ctrl+C stops at `stop_at`, once. */
function two_page_env(): { env: Env; stop_next_run: (stop_at: StopPoint) => AbortSignal } {
  let controller = new AbortController();
  let stop_at: StopPoint | undefined;
  const stop = (point: StopPoint): void => {
    if (stop_at !== point) return;
    stop_at = undefined;
    controller.abort();
    throw new Error('request aborted');
  };
  const env = build_env(CHANNEL, {
    list_channel_messages_page: vi.fn(async (_channel, url?: string) => {
      if (url === undefined) return { roots: [root(message('m1'))], next_link: 'page-2' };
      stop('second page request');
      return { roots: [root(message('m2'))] };
    }),
    list_replies: vi.fn(async (_channel, root_id: string) => {
      if (root_id === 'm2') stop('second page replies');
      return [];
    }),
  });
  return {
    env,
    stop_next_run: (point) => {
      controller = new AbortController();
      stop_at = point;
      return controller.signal;
    },
  };
}

function run(env: Env, abort_signal?: AbortSignal) {
  return env.service.backup_team(TENANT, TEAM, {
    ...(abort_signal === undefined ? {} : { abort_signal }),
    should_interrupt: () => abort_signal?.aborted === true,
  });
}

async function save(env: Env, snapshot: TeamsSnapshotIndex | undefined) {
  if (snapshot === undefined) throw new Error('the run wrote no snapshot');
  const factory = { create_readonly: async () => env.harness.ctx };
  const service = new TeamsSaveService(
    factory as unknown as TenantContextFactory,
    env.indexes,
    env.shards,
  );
  return service.save_snapshot(TENANT, TEAM, {
    snapshot_id: snapshot.snapshot_id,
    output: collecting_writable().stream,
  });
}

describe('TeamsBackupService with a channel stopped by Ctrl+C (#1138)', () => {
  it.each<StopPoint>(['second page request', 'second page replies'])(
    'marks the partly captured channel when the stop lands in the %s',
    async (stop_at) => {
      const { env, stop_next_run } = two_page_env();

      const stopped = await run(env, stop_next_run(stop_at));

      expect(stopped.interrupted).toBe(true);
      expect(Object.keys((await latest_shard(env)).threads)).toEqual(['m1']);
      expect(stopped.snapshot?.incomplete_channel_ids).toEqual([CHANNEL_ID]);
      expect((await save(env, stopped.snapshot)).incomplete_channel_ids).toEqual([CHANNEL_ID]);
    },
  );

  it('clears the marker in the run that finishes the read', async () => {
    const { env, stop_next_run } = two_page_env();
    await run(env, stop_next_run('second page request'));

    const finished = await run(env);

    expect(finished.summary.healthy).toBe(true);
    expect(Object.keys((await latest_shard(env)).threads)).toEqual(['m1', 'm2']);
    expect(finished.snapshot?.incomplete_channel_ids ?? []).toEqual([]);
  });

  it('clears the marker also when the finishing run finds no new messages', async () => {
    let stop_run: AbortController | undefined;
    const env = build_env(CHANNEL, {
      list_channel_messages_page: vi.fn(async (_channel, url?: string) => {
        if (url === undefined) return { roots: [root(message('m1'))], next_link: 'page-2' };
        if (stop_run !== undefined) {
          stop_run.abort();
          throw new Error('request aborted');
        }
        return { roots: [] };
      }),
    });
    stop_run = new AbortController();
    const stopped = await run(env, stop_run.signal);
    stop_run = undefined;

    const finished = await run(env);

    expect(stopped.snapshot?.incomplete_channel_ids).toEqual([CHANNEL_ID]);
    expect(finished.snapshot?.incomplete_channel_ids ?? []).toEqual([]);
    expect(finished.snapshot?.channels[0]?.shard_key).toBe(
      stopped.snapshot?.channels[0]?.shard_key,
    );
    expect((await run(env)).summary.no_snapshot_reason).toBe('no_changes');
  });

  it('keeps the last complete capture unmarked when the stop comes before any change', async () => {
    const { env, stop_next_run } = two_page_env();
    await run(env);

    const stopped = await run(env, stop_next_run('second page request'));

    expect(stopped.interrupted).toBe(true);
    expect(stopped.snapshot).toBeUndefined();
    expect(Object.keys((await latest_shard(env)).threads)).toEqual(['m1', 'm2']);
  });
});
