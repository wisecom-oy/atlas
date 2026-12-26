import type {
  TeamsBackupResult,
  TeamsChannelIndexEntry,
  TeamsChannelShardRepository,
  TeamsSnapshotIndex,
  TenantContext,
} from '@wisecom/atlas-types';
import type { RetentionExtension } from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import {
  extend_snapshot_retention,
  with_retention_extension,
  type ReferencedSnapshot,
} from '@wisecom/atlas-core/services/shared/retention-extension/extend-snapshot-retention';
import type { TeamBackupRun } from '@/services/backup/team-backup-run';
import { TEAMS_KEYS } from '@/services/shared/storage-keys';
import { message_thread_blobs } from '@/services/shared/thread-blobs';

/**
 * Locks what the team's newest snapshot reuses until the run's retain-until instant, when the run
 * asked for it, and adds the counts to its result. Runs after the index and cursors are saved.
 */
export async function extend_run_retention(
  run: TeamBackupRun,
  extension: RetentionExtension | undefined,
  previous: TeamsSnapshotIndex | undefined,
  result: TeamsBackupResult,
): Promise<TeamsBackupResult> {
  if (extension === undefined) return result;
  const { ctx, lease, options, ports, team_id } = run;
  const outcome = await extend_snapshot_retention(
    {
      ctx,
      lease,
      owner: { workload: 'teams', owner_id: team_id },
      extension,
      force_full: options.force_full === true,
      should_interrupt: () =>
        options.should_interrupt?.() === true || options.abort_signal?.aborted === true,
    },
    referenced_snapshot(ctx, ports.shards, { written: result.snapshot, previous }),
  );
  return with_retention_extension(result, outcome);
}

/** An index names one shard per channel, and a shard names the blobs of all its threads. */
function referenced_snapshot(
  ctx: TenantContext,
  shards: TeamsChannelShardRepository,
  indexes: {
    readonly written: TeamsSnapshotIndex | undefined;
    readonly previous: TeamsSnapshotIndex | undefined;
  },
): ReferencedSnapshot | undefined {
  const { written, previous } = indexes;
  const newest = written ?? previous;
  if (newest === undefined) return undefined;
  return {
    snapshot_id: newest.snapshot_id,
    previous_snapshot_id: previous?.snapshot_id,
    documents: async () => [
      TEAMS_KEYS.manifest_key(newest.team_id, newest.snapshot_id),
      ...newest.channels.map((channel) => channel.shard_key),
    ],
    content: () => shard_blobs(ctx, shards, newest.channels),
    added_content: () => added_blobs(ctx, shards, newest.channels, previous?.channels ?? []),
  };
}

/** The blobs of the channels whose shard changed, without those their earlier shard named. */
async function added_blobs(
  ctx: TenantContext,
  shards: TeamsChannelShardRepository,
  channels: readonly TeamsChannelIndexEntry[],
  previous: readonly TeamsChannelIndexEntry[],
): Promise<string[]> {
  const earlier_shards = new Map(previous.map((entry) => [entry.channel_id, entry.shard_key]));
  const changed = channels.filter(
    ({ channel_id, shard_key }) => earlier_shards.get(channel_id) !== shard_key,
  );
  const changed_ids = new Set(changed.map(({ channel_id }) => channel_id));
  const known = new Set(
    await shard_blobs(
      ctx,
      shards,
      previous.filter(({ channel_id }) => changed_ids.has(channel_id)),
    ),
  );
  return (await shard_blobs(ctx, shards, changed)).filter((key) => !known.has(key));
}

/** Reads one shard at a time, since a busy channel's can be large. */
async function shard_blobs(
  ctx: TenantContext,
  shards: TeamsChannelShardRepository,
  channels: readonly TeamsChannelIndexEntry[],
): Promise<string[]> {
  const keys: string[] = [];
  for (const { shard_key } of channels) {
    const { threads } = await shards.load(ctx, shard_key);
    for (const thread of Object.values(threads)) {
      for (const blob of message_thread_blobs(thread)) keys.push(blob.storage_key);
    }
  }
  return keys;
}
