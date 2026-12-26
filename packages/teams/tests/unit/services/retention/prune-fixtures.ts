import { createHash } from 'node:crypto';
import type {
  TeamsChannelShard,
  TeamsMessageRef,
  TeamsSnapshotIndex,
  TeamsThread,
  TenantContext,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  in_memory_versioned_storage,
  type InMemoryVersionedStorage,
} from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3TeamsChannelCheckpointRepository } from '@/adapters/s3-teams-channel-checkpoint-repository.adapter';
import { S3TeamsChannelShardRepository } from '@/adapters/s3-teams-channel-shard-repository.adapter';
import { S3TeamsIndexRepository } from '@/adapters/s3-teams-index-repository.adapter';
import { TeamsSnapshotPruneService } from '@/services/retention/prune.service';
import { TEAMS_KEYS } from '@/services/shared/storage-keys';

export const TEAM = '00000000-0000-0000-0000-000000000042';
export const CHANNEL = 'channel-1';

export const day = (n: number): Date => new Date(Date.UTC(2026, 0, n));
export const snapshot_id = (n: number): string => `teams-snap-${day(n).getTime()}-aaaaaa`;

/** The team's bucket with real encryption and versions, its repositories, and the prune. */
export interface TeamsPruneRig {
  readonly ctx: TenantContext;
  readonly bucket: InMemoryVersionedStorage;
  readonly indexes: S3TeamsIndexRepository;
  readonly shards: S3TeamsChannelShardRepository;
  readonly checkpoints: S3TeamsChannelCheckpointRepository;
  readonly service: TeamsSnapshotPruneService;
}

export function teams_prune_rig(): TeamsPruneRig {
  const bucket = in_memory_versioned_storage();
  const ctx: TenantContext = {
    ...in_memory_tenant_context('tenant-1').ctx,
    storage: bucket.storage,
  };
  const indexes = new S3TeamsIndexRepository();
  const shards = new S3TeamsChannelShardRepository();
  const checkpoints = new S3TeamsChannelCheckpointRepository();
  const service = new TeamsSnapshotPruneService(
    tenant_factory_for(ctx),
    indexes,
    shards,
    checkpoints,
    stub_owner_leases().leases,
  );
  return { ctx, bucket, indexes, shards, checkpoints, service };
}

/** Stores one message blob under the team's data prefix and returns its ref. */
export async function message_blob(ctx: TenantContext, name: string): Promise<TeamsMessageRef> {
  const bytes = Buffer.from(JSON.stringify({ id: name }));
  const storage_key = TEAMS_KEYS.data_key(TEAM, name);
  await ctx.storage.put(storage_key, ctx.encrypt(bytes, storage_key));
  return {
    storage_key,
    checksum: createHash('sha256').update(bytes).digest('hex'),
    size_bytes: bytes.length,
    last_modified_at: '2026-01-01T00:00:00.000Z',
    hosted: {},
  };
}

/** Saves the channel's shard holding `threads`, then snapshot `n`'s index naming it. */
export async function save_snapshot(
  rig: TeamsPruneRig,
  n: number,
  threads: Record<string, TeamsThread>,
  object_lock?: TeamsSnapshotIndex['object_lock'],
): Promise<string> {
  const shard = {
    format_version: 1,
    team_id: TEAM,
    channel_id: CHANNEL,
    channel: { id: CHANNEL, displayName: 'General' },
    members: [],
    tabs: [],
    read_mode: 'full',
    threads,
  } as unknown as TeamsChannelShard;
  const stored = await rig.shards.save(rig.ctx, shard);
  const index: TeamsSnapshotIndex = {
    id: `${TEAM}-${snapshot_id(n)}`,
    format_version: 1,
    tenant_id: 'tenant-1',
    team_id: TEAM,
    snapshot_id: snapshot_id(n),
    created_at: day(n),
    team: { id: TEAM },
    members: [],
    channels: [
      {
        channel_id: CHANNEL,
        display_name: 'General',
        shard_key: stored.storage_key,
        shard_checksum: stored.checksum,
        thread_count: Object.keys(threads).length,
        message_count: Object.keys(threads).length,
        size_bytes: 0,
      },
    ],
    totals: { thread_count: 1, message_count: 1, size_bytes: 0 },
    ...(object_lock ? { object_lock } : {}),
  };
  await rig.indexes.save(rig.ctx, index);
  return stored.storage_key;
}

/** An interrupted read of the channel that stored a message and a hosted image no index names. */
export async function unfinished_read(rig: TeamsPruneRig) {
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
