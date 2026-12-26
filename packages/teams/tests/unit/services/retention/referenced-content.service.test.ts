import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { read_only_storage } from '@wisecom/atlas-types/testing/object-storage/read-only-storage';
import {
  content_keys_under,
  run_content_sweep,
} from '@wisecom/atlas-types/testing/retention/content-sweep-outcome';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { TeamsReferencedContentService } from '@/services/retention/referenced-content.service';
import {
  TEAMS_KEYS,
  teams_checkpoint_segment_key,
  teams_hosted_content_key,
  teams_shard_prefix_for,
} from '@/services/shared/storage-keys';
import {
  CHANNEL,
  TEAM,
  message_blob,
  save_snapshot,
  snapshot_id,
  teams_prune_rig,
  unfinished_read,
  type TeamsPruneRig,
} from './prune-fixtures';

/** Issue #1150: the content a team's shards and unfinished reads reference, read only. */

const CONTENT = [TEAMS_KEYS.data_prefix_for(TEAM), teams_shard_prefix_for(TEAM)];
const index_key = (n: number): string => TEAMS_KEYS.manifest_key(TEAM, snapshot_id(n));

/** Stores one hosted image under the team's `hosted/` directory and returns its ref. */
async function hosted_blob({ ctx }: TeamsPruneRig, name: string) {
  const storage_key = teams_hosted_content_key(TEAM, name);
  await ctx.storage.put(storage_key, ctx.encrypt(Buffer.from(name), storage_key));
  return { storage_key, checksum: name, size_bytes: name.length };
}

/**
 * Two snapshots, an unfinished read, and content in every place a shard names it: a message, a
 * reply, a hosted image, and the version kept of a deleted message with its own hosted image.
 * Nothing names the `orphan` message, the `orphan-image`, or the shard whose index is gone.
 */
async function rig() {
  const team = teams_prune_rig();
  const { ctx } = team;
  const image = await hosted_blob(team, 'image');
  const kept_image = await hosted_blob(team, 'kept-image');
  const root = { ...(await message_blob(ctx, 'root')), hosted: { h1: image } };
  const kept = { ...(await message_blob(ctx, 'kept')), hosted: { h2: kept_image } };
  const deleted = { ...(await message_blob(ctx, 'deleted')), kept };
  const reply = await message_blob(ctx, 'reply');
  const shard_1 = await save_snapshot(team, 1, { r1: { root, replies: { p1: reply } } });
  const shard_2 = await save_snapshot(team, 2, { r1: { root, replies: { p1: deleted } } });
  const orphan_shard = await save_snapshot(team, 3, { r1: { root, replies: {} } });
  await ctx.storage.delete(index_key(3));
  const orphans = [
    (await message_blob(ctx, 'orphan')).storage_key,
    (await hosted_blob(team, 'orphan-image')).storage_key,
    orphan_shard,
  ];
  const { pending, journaled } = await unfinished_read(team);
  const referenced = [image, kept_image, root, kept, deleted, reply, pending, journaled]
    .map((ref) => ref.storage_key)
    .concat(shard_1, shard_2);

  const view = read_only_storage(ctx.storage);
  const find = async () =>
    new TeamsReferencedContentService(
      tenant_factory_for({ ...ctx, storage: view.storage }),
      team.indexes,
      team.shards,
      team.checkpoints,
    ).find_referenced_content('tenant-1', TEAM, {
      candidates: await content_keys_under(ctx.storage, CONTENT),
    });
  return { ...team, view, find, orphans, referenced, shard_1 };
}

describe('TeamsReferencedContentService', () => {
  it('answers as the sweep decides, from a store that refuses every write', async () => {
    const { ctx, service, find, view, orphans, referenced } = await rig();

    const answer = await find();
    const sweep = await run_content_sweep(ctx.storage, CONTENT, (options) =>
      service.prune_snapshots('tenant-1', TEAM, options),
    );

    expect([...sweep.deleted].sort()).toEqual([...orphans].sort());
    expect([...sweep.kept].sort()).toEqual([...referenced].sort());
    expect(answer).toEqual({
      status: 'complete',
      referenced: sweep.kept,
      unreferenced: sweep.deleted,
    });
    expect(view.refused).toEqual([]);
  });

  it.each(['damaged', 'missing'])(
    'has no answer while a shard is %s, and names it',
    async (how) => {
      const { ctx, find, shard_1 } = await rig();
      if (how === 'missing') await ctx.storage.delete(shard_1);
      else await ctx.storage.put(shard_1, Buffer.from('damaged'));

      expect(await find()).toEqual({
        status: 'unknown',
        reason: 'unreadable_objects',
        unreadable_keys: [shard_1],
      });
    },
  );

  it('has no answer while a segment of an unfinished read is damaged', async () => {
    const { ctx, find } = await rig();
    const key = teams_checkpoint_segment_key(TEAM, CHANNEL, 'seg-0');
    await ctx.storage.put(key, Buffer.from('damaged'));

    expect(await find()).toMatchObject({ status: 'unknown', reason: 'unreadable_objects' });
  });

  it('has no answer for a damaged index, or one a newer Atlas wrote', async () => {
    const damaged = await rig();
    await damaged.ctx.storage.put(index_key(1), Buffer.from('damaged'));
    expect(await damaged.find()).toEqual({
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadable_keys: [index_key(1)],
    });

    const newer = await rig();
    const body = Buffer.from(JSON.stringify({ format_version: 99 }));
    await newer.ctx.storage.put(index_key(4), newer.ctx.encrypt(body, index_key(4)));
    expect(await newer.find()).toMatchObject({ status: 'unknown', reason: 'unreadable_objects' });
  });

  it('has no answer while an index is quarantined', async () => {
    const { ctx, find } = await rig();
    await ctx.storage.put(`_quarantine/${index_key(4)}`, Buffer.from('damaged'));

    expect(await find()).toEqual({ status: 'unknown', reason: 'quarantined_objects' });
  });
});
