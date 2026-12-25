import { describe, expect, it } from 'vitest';
import type { TeamsGraphResource } from '@wisecom/atlas-types';
import { teams_shard_prefix_for } from '@/services/shared/storage-keys';
import {
  build_env,
  CHANNEL,
  latest_shard,
  TEAM,
  TENANT,
  type Env,
} from './backup.service-storage-harness';
import { CHANNEL_WITH_EMAIL } from './channel-backup-processor-harness';
import { FakeChannelGraph, KilledRun } from './fake-channel-graph';
import { DELETED_AT } from './thread-store-harness';

interface Rig {
  readonly env: Env;
  readonly graph: FakeChannelGraph;
  /** Runs one backup that dies when it writes its channel shard, after the read finished. */
  readonly run_killed_at_shard_write: () => Promise<void>;
  /** Runs one backup whose channel read dies at the request `at` names. */
  readonly run_stopped_at_request: (at: string) => Promise<void>;
}

function rig(channel: TeamsGraphResource = CHANNEL_WITH_EMAIL, page_size?: number): Rig {
  const graph = new FakeChannelGraph(page_size);
  let kill_shard_write = false;
  const env = build_env(channel, graph.connector(), (storage) => ({
    ...storage,
    put: async (key, ...rest) => {
      if (kill_shard_write && key.startsWith(teams_shard_prefix_for(TEAM))) throw new KilledRun();
      return storage.put(key, ...rest);
    },
  }));
  return {
    env,
    graph,
    run_killed_at_shard_write: async () => {
      kill_shard_write = true;
      await expect(env.service.backup_team(TENANT, TEAM)).rejects.toBeInstanceOf(KilledRun);
      kill_shard_write = false;
      graph.take_requests();
    },
    run_stopped_at_request: async (at) => {
      graph.before_request = (request) => {
        if (request === at) throw new KilledRun(at);
      };
      const result = await env.service.backup_team(TENANT, TEAM);
      expect(result.summary.errors).toEqual([expect.stringContaining(at)]);
      graph.before_request = () => undefined;
      graph.take_requests();
    },
  };
}

async function healthy_backup(env: Env): Promise<void> {
  const { summary } = await env.service.backup_team(TENANT, TEAM);
  expect(summary).toMatchObject({ healthy: true, errors: [], warnings: [] });
}

/** The latest snapshot's root messages, by ID, as text or the time they were removed. */
async function stored_roots(env: Env): Promise<Record<string, string>> {
  const { threads } = await latest_shard(env);
  const entries = Object.entries(threads).map(async ([id, thread]) => {
    if (thread.deleted_at !== undefined) return [id, `removed ${thread.deleted_at}`] as const;
    const encrypted = await env.harness.ctx.storage.get(thread.root.storage_key);
    const plaintext = env.harness.ctx.decrypt(encrypted, thread.root.storage_key);
    const root = JSON.parse(plaintext.toString('utf8')) as { body: { content: string } };
    return [id, root.body.content] as const;
  });
  return Object.fromEntries((await Promise.all(entries)).sort(([a], [b]) => (a < b ? -1 : 1)));
}

describe.each([
  ['with a mail address', CHANNEL_WITH_EMAIL],
  ['without a mail address, which has no delta link', CHANNEL],
])('a run that resumes a finished read of a channel %s (#1171)', (_label, channel) => {
  it('stores what was posted, edited and removed since the stop', async () => {
    const { env, graph, run_killed_at_shard_write } = rig(channel);
    for (const id of ['m1', 'm2', 'm3']) graph.post(id);
    await run_killed_at_shard_write();
    graph.post('m2', 'edited');
    graph.remove('m3');
    graph.post('m4');

    await healthy_backup(env);

    const roots = await stored_roots(env);
    expect(roots).toMatchObject({ m1: 'text of m1', m2: 'edited', m4: 'text of m4' });
    expect(roots.m3).toMatch(/^removed /);
  });

  it('keeps the content it read of a message that was removed before the resume', async () => {
    const { env, graph, run_killed_at_shard_write } = rig(channel);
    graph.post('m1');
    await run_killed_at_shard_write();
    graph.remove('m1');

    await healthy_backup(env);

    expect((await latest_shard(env)).threads.m1?.root.kept).toBeDefined();
  });

  it('stores a later change also when the run before it was a resumed one', async () => {
    const { env, graph, run_killed_at_shard_write } = rig(channel);
    graph.post('m1');
    await run_killed_at_shard_write();
    await healthy_backup(env);
    graph.post('m2');

    await healthy_backup(env);

    expect(Object.keys(await stored_roots(env))).toEqual(['m1', 'm2']);
  });
});

describe('the catch-up of a resumed read', () => {
  it('records a message posted and removed since the stop as removed', async () => {
    const { env, graph, run_killed_at_shard_write } = rig();
    graph.post('m1');
    await run_killed_at_shard_write();
    graph.post('m2');
    graph.remove('m2');

    await healthy_backup(env);

    expect(await stored_roots(env)).toEqual({ m1: 'text of m1', m2: `removed ${DELETED_AT}` });
  });

  it('costs one request when nothing changed since the stop', async () => {
    const { env, graph, run_killed_at_shard_write } = rig();
    graph.post('m1');
    await run_killed_at_shard_write();

    await healthy_backup(env);

    expect(graph.take_requests()).toEqual(['delta delta:1']);
  });

  it('is not run by a read that was not resumed', async () => {
    const { env, graph } = rig();
    graph.post('m1');
    await healthy_backup(env);
    graph.take_requests();

    await healthy_backup(env);

    expect(graph.take_requests()).toEqual(['delta delta:1']);
  });

  it('follows the listing a stopped full read continues from its saved page', async () => {
    const { env, graph, run_stopped_at_request } = rig(CHANNEL_WITH_EMAIL, 1);
    for (const id of ['m1', 'm2', 'm3']) graph.post(id);
    await run_stopped_at_request('list page:2');
    graph.post('m1', 'edited');

    await healthy_backup(env);

    expect(graph.take_requests()).toEqual(['list page:2', 'delta delta:3']);
    expect(await stored_roots(env)).toEqual({
      m1: 'edited',
      m2: 'text of m2',
      m3: 'text of m3',
    });
  });

  it('follows a delta read a stopped run left between two pages', async () => {
    const { env, graph, run_stopped_at_request } = rig(CHANNEL_WITH_EMAIL, 1);
    graph.post('m1');
    await healthy_backup(env);
    graph.post('m2');
    graph.post('m3');
    await run_stopped_at_request('delta delta:1+1@3');
    graph.post('m2', 'edited');

    await healthy_backup(env);

    expect(graph.take_requests()).toEqual(['delta delta:1+1@3', 'delta delta:3']);
    expect(await stored_roots(env)).toMatchObject({ m2: 'edited', m3: 'text of m3' });
  });

  it('is run again in full by the run after a second kill', async () => {
    const { env, graph, run_killed_at_shard_write, run_stopped_at_request } = rig(
      CHANNEL_WITH_EMAIL,
      1,
    );
    graph.post('m1');
    await run_killed_at_shard_write();
    graph.post('m2');
    graph.post('m3');
    await run_stopped_at_request('delta delta:1+1@3');
    graph.post('m2', 'edited');
    graph.post('m4');

    await healthy_backup(env);

    expect(await stored_roots(env)).toEqual({
      m1: 'text of m1',
      m2: 'edited',
      m3: 'text of m3',
      m4: 'text of m4',
    });
  });

  it('stops on Ctrl+C and leaves the rest to the next run', async () => {
    const { env, graph, run_killed_at_shard_write } = rig(CHANNEL_WITH_EMAIL, 1);
    graph.post('m1');
    await run_killed_at_shard_write();
    graph.post('m2');
    graph.post('m3');
    const controller = new AbortController();
    graph.before_request = (request) => {
      if (request !== 'delta delta:1+1@3') return;
      controller.abort();
      throw new Error('request aborted');
    };

    const stopped = await env.service.backup_team(TENANT, TEAM, {
      abort_signal: controller.signal,
      should_interrupt: () => controller.signal.aborted,
    });
    graph.before_request = () => undefined;

    expect(stopped.interrupted).toBe(true);
    expect(stopped.summary.healthy).toBe(false);
    await healthy_backup(env);
    expect(Object.keys(await stored_roots(env))).toEqual(['m1', 'm2', 'm3']);
  });

  it('reads the channel in full when its link expired, older threads included', async () => {
    const { env, graph, run_killed_at_shard_write } = rig();
    graph.post('old');
    graph.post('old-removed');
    graph.post('m1');
    graph.beyond_delta_window.add('old').add('old-removed');
    await run_killed_at_shard_write();
    graph.post('old', 'edited');
    graph.remove('old-removed');
    graph.expired.add('delta:3');

    await healthy_backup(env);

    expect((await latest_shard(env)).read_mode).toBe('full');
    const roots = await stored_roots(env);
    expect(roots).toMatchObject({ old: 'edited', m1: 'text of m1' });
    expect(roots['old-removed']).toMatch(/^removed /);
  });

  it('loses nothing older when the full read after an expired link is killed too', async () => {
    const { env, graph, run_killed_at_shard_write, run_stopped_at_request } = rig(
      CHANNEL_WITH_EMAIL,
      1,
    );
    for (const id of ['m0', 'm1', 'm2', 'm3']) graph.post(id);
    graph.beyond_delta_window.add('m2').add('m3');
    await run_killed_at_shard_write();
    graph.post('m2', 'edited');
    graph.remove('m3');
    graph.expired.add('delta:4');
    await run_stopped_at_request('list page:2');

    await healthy_backup(env);

    expect((await stored_roots(env)).m2).toBe('edited');
    const removed = (await latest_shard(env)).threads.m3;
    expect(removed?.deleted_at).toBeDefined();
  });
});
