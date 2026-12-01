import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { teams_checkpoint_segment_key } from '@/services/shared/storage-keys';
import {
  CHANNEL,
  TEAM,
  day,
  message_blob,
  save_snapshot,
  snapshot_id,
  teams_prune_rig,
  type TeamsPruneRig,
} from './prune-fixtures';

/** Issue #988: prune a team's snapshots, and the shards and blobs only they referenced. */

/**
 * Two daily snapshots of one thread. Its reply was edited between them, so the first snapshot's
 * shard and reply blob are referenced by nothing newer.
 */
async function two_snapshots(rig: TeamsPruneRig) {
  const root = await message_blob(rig.ctx, 'root');
  const reply_1 = await message_blob(rig.ctx, 'reply-v1');
  const reply_2 = await message_blob(rig.ctx, 'reply-v2');
  const shard_1 = await save_snapshot(rig, 1, { r1: { root, replies: { p1: reply_1 } } });
  const shard_2 = await save_snapshot(rig, 2, { r1: { root, replies: { p1: reply_2 } } });
  return { root, reply_1, reply_2, shard_1, shard_2 };
}

/** An interrupted read of the channel that stored a message and a hosted image no index names. */
async function unfinished_read(rig: TeamsPruneRig) {
  const pending = await message_blob(rig.ctx, 'pending');
  const journaled = await message_blob(rig.ctx, 'journaled');
  await rig.checkpoints.save_segment(rig.ctx, TEAM, CHANNEL, 'seg-0', {
    threads: { r9: { root: pending, replies: {} } },
    seen: ['r9'],
  });
  await rig.checkpoints.save_hosted_entry(rig.ctx, TEAM, CHANNEL, 'h-0', {
    key: 'r9//h1',
    ref: journaled,
  });
  await rig.checkpoints.save_head(rig.ctx, {
    format_version: 1,
    team_id: TEAM,
    channel_id: CHANNEL,
    baseline_shard_key: undefined,
    start_link: undefined,
    mode: 'full',
    phase: 'list',
    next_page: 'https://graph.example/next',
    pending_delta_link: undefined,
    segments: ['seg-0'],
    failed_roots: {},
    hosted_recheck: {},
    updated_at: '2026-01-03T00:00:00.000Z',
  });
  return { pending, journaled };
}

const exists = (rig: TeamsPruneRig, key: string) => rig.ctx.storage.exists(key);

describe('TeamsSnapshotPruneService', () => {
  it('removes old indexes and the shards and blobs no kept snapshot references', async () => {
    const rig = teams_prune_rig();
    const { root, reply_1, reply_2, shard_1, shard_2 } = await two_snapshots(rig);

    const result = await rig.service.prune_snapshots('tenant-1', TEAM, { before: day(2) });

    expect(result).toMatchObject({
      removed_snapshot_ids: [snapshot_id(1)],
      baseline_snapshot_ids: [],
      interrupted: false,
    });
    expect(result.content_sweep_skipped).toBeUndefined();
    expect(await exists(rig, shard_1)).toBe(false);
    expect(await exists(rig, reply_1.storage_key)).toBe(false);
    for (const key of [shard_2, root.storage_key, reply_2.storage_key]) {
      expect(await exists(rig, key)).toBe(true);
    }
    const kept = await rig.indexes.find_by_snapshot(rig.ctx, TEAM, snapshot_id(2));
    const shard = await rig.shards.load(rig.ctx, kept?.channels[0]?.shard_key ?? '');
    expect(Object.keys(shard.threads)).toEqual(['r1']);
  });

  it('keeps the blobs an unfinished channel read stored, so the next backup can resume it', async () => {
    const rig = teams_prune_rig();
    const { reply_1 } = await two_snapshots(rig);
    const { pending, journaled } = await unfinished_read(rig);

    const result = await rig.service.prune_snapshots('tenant-1', TEAM, { before: day(2) });

    expect(result.content_sweep_skipped).toBeUndefined();
    expect(await exists(rig, pending.storage_key)).toBe(true);
    expect(await exists(rig, journaled.storage_key)).toBe(true);
    expect(await exists(rig, reply_1.storage_key)).toBe(false);
  });

  it('sweeps nothing while a checkpoint segment cannot be read', async () => {
    const rig = teams_prune_rig();
    const { reply_1 } = await two_snapshots(rig);
    await unfinished_read(rig);
    await rig.ctx.storage.put(
      teams_checkpoint_segment_key(TEAM, CHANNEL, 'seg-0'),
      Buffer.from('damaged'),
    );

    const result = await rig.service.prune_snapshots('tenant-1', TEAM, { before: day(2) });

    expect(result.removed_snapshot_ids).toEqual([snapshot_id(1)]);
    expect(result.content_sweep_skipped).toBe('unreadable_objects');
    expect(await exists(rig, reply_1.storage_key)).toBe(true);
  });

  it('reports a dry run and changes nothing', async () => {
    const rig = teams_prune_rig();
    const { reply_1, shard_1 } = await two_snapshots(rig);

    const result = await rig.service.prune_snapshots('tenant-1', TEAM, {
      before: day(2),
      dry_run: true,
    });

    expect(result).toMatchObject({ dry_run: true, removed_snapshot_ids: [snapshot_id(1)] });
    expect(result.deleted_manifests).toBe(1);
    expect(result.deleted_objects).toBe(2);
    expect(await exists(rig, shard_1)).toBe(true);
    expect(await exists(rig, reply_1.storage_key)).toBe(true);
  });

  it('predicts in a dry run that Object Lock keeps an old index and what it references', async () => {
    const rig = teams_prune_rig();
    const root = await message_blob(rig.ctx, 'root');
    const locked_reply = await message_blob(rig.ctx, 'locked-reply');
    await save_snapshot(
      rig,
      1,
      { r1: { root, replies: { p1: locked_reply } } },
      {
        requested: { mode: 'GOVERNANCE', retention_days: 3650 },
        effective: { mode: 'GOVERNANCE', retain_until: '2099-01-01T00:00:00.000Z' },
      },
    );
    await save_snapshot(rig, 2, { r1: { root, replies: {} } });

    const result = await rig.service.prune_snapshots('tenant-1', TEAM, {
      before: day(2),
      dry_run: true,
    });

    expect(result.removed_snapshot_ids).toEqual([]);
    expect(result.retained_manifest_keys).toHaveLength(1);
    // The retained index still names its shard, so neither it nor the reply counts as removable.
    expect(result.deleted_objects).toBe(0);
  });

  it('keeps the newest snapshot whatever the cut-off', async () => {
    const rig = teams_prune_rig();
    const { root, reply_2, shard_2 } = await two_snapshots(rig);

    const result = await rig.service.prune_snapshots('tenant-1', TEAM, { before: day(99) });

    expect(result.removed_snapshot_ids).toEqual([snapshot_id(1)]);
    for (const key of [shard_2, root.storage_key, reply_2.storage_key]) {
      expect(await exists(rig, key)).toBe(true);
    }
  });
});
