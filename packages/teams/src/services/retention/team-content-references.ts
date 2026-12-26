import type { ReferencedKeySet } from '@wisecom/atlas-core/services/retention/referenced-key-set';
import { unreadable_keys_of } from '@wisecom/atlas-core/services/retention/remaining-references';
import type { ReferenceScanOutcome } from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import {
  UnreadableContentError,
  UnreadableObjectsError,
  UnsupportedFormatVersionError,
  type TeamsChannelCheckpointRepository,
  type TeamsChannelShard,
  type TeamsChannelShardRepository,
  type TeamsSnapshotIndex,
  type TeamsThread,
  type TenantContext,
} from '@wisecom/atlas-types';
import { teams_meta_prefix_for } from '@/services/shared/storage-keys';
import { message_thread_blobs } from '@/services/shared/thread-blobs';

/** What the scan reads: the team's storage and the repositories that decode its objects. */
export interface TeamReferenceSources {
  readonly ctx: TenantContext;
  readonly team_id: string;
  readonly shards: TeamsChannelShardRepository;
  readonly checkpoints: TeamsChannelCheckpointRepository;
}

/**
 * Collects every content key a team's remaining snapshots, and its unfinished channel reads, still
 * need. A snapshot index names its channel shards; each shard names the message, kept-version and
 * hosted-content blobs of every thread. A read that was interrupted keeps the blobs it stored in
 * its checkpoint, which no index names yet, and a resumed backup builds its shard from them.
 *
 * Any object whose references are unknown, because it is damaged or written by a newer format,
 * ends the scan as unreadable, and the sweep then deletes nothing.
 */
export class TeamContentReferenceScan {
  private readonly _shard_keys = new Set<string>();

  constructor(private readonly _sources: TeamReferenceSources) {}

  /** Records the shards a remaining index names; returns them as direct references. */
  note_index(index: TeamsSnapshotIndex): string[] {
    const keys = index.channels.map((channel) => channel.shard_key);
    for (const key of keys) this._shard_keys.add(key);
    return keys;
  }

  /** Adds the blobs of every noted shard and of every unfinished channel read. */
  async add_to(references: ReferencedKeySet): Promise<ReferenceScanOutcome> {
    try {
      await this.add_shard_blobs(references);
      await this.add_checkpoint_blobs(references);
      return 'complete';
    } catch (err) {
      if (!holds_unknown_references(err)) throw err;
      return { unreadable_keys: unreadable_keys_of(err) };
    }
  }

  private async add_shard_blobs(references: ReferencedKeySet): Promise<void> {
    for (const key of this._shard_keys) {
      add_thread_blobs(Object.values((await this.load_shard(key)).threads), references);
    }
  }

  /** Loads one shard; a failure that leaves its references unknown names the shard's key. */
  private async load_shard(key: string): Promise<TeamsChannelShard> {
    const { ctx, shards } = this._sources;
    try {
      return await shards.load(ctx, key);
    } catch (err) {
      if (!holds_unknown_references(err)) throw err;
      throw new UnreadableObjectsError('A Teams channel shard could not be read', [key], {
        cause: err,
      });
    }
  }

  /**
   * Adds the blobs an unfinished read stored: the threads of each segment its head names, legacy
   * hosted entries inside segments, and the hosted-journal entries beside the head. A damaged head
   * is skipped, because the next backup discards it and starts the channel's read again.
   */
  private async add_checkpoint_blobs(references: ReferencedKeySet): Promise<void> {
    for (const channel_id of await this.checkpointed_channels()) {
      await this.add_channel_checkpoint_blobs(channel_id, references);
    }
  }

  private async add_channel_checkpoint_blobs(
    channel_id: string,
    references: ReferencedKeySet,
  ): Promise<void> {
    const { ctx, team_id, checkpoints } = this._sources;
    const head = await load_head_unless_damaged(checkpoints, ctx, team_id, channel_id);
    if (head === undefined) return;
    for (const name of head.segments) {
      const segment = await checkpoints.load_segment(ctx, team_id, channel_id, name);
      add_thread_blobs(Object.values(segment.threads), references);
      for (const hosted of Object.values(segment.hosted ?? {})) references.add(hosted.storage_key);
    }
    for (const entry of await checkpoints.load_hosted_entries(ctx, team_id, channel_id)) {
      references.add(entry.ref.storage_key);
    }
  }

  /** The channels with any checkpoint object, from one listing of the team's checkpoints. */
  private async checkpointed_channels(): Promise<Set<string>> {
    const prefix = `${teams_meta_prefix_for(this._sources.team_id)}checkpoints/`;
    const channels = new Set<string>();
    for (const key of await this._sources.ctx.storage.list(prefix)) {
      const channel_id = key.slice(prefix.length).split('/')[0];
      if (channel_id) channels.add(channel_id);
    }
    return channels;
  }
}

/** Whether a read failed because the object is damaged, missing, or of a newer format. */
function holds_unknown_references(err: unknown): boolean {
  return err instanceof UnreadableContentError || err instanceof UnsupportedFormatVersionError;
}

/** Adds every blob of the threads; a `null` thread left the working set and holds none. */
function add_thread_blobs(
  threads: readonly (TeamsThread | null)[],
  references: ReferencedKeySet,
): void {
  for (const thread of threads) {
    if (thread === null) continue;
    for (const blob of message_thread_blobs(thread)) references.add(blob.storage_key);
  }
}

async function load_head_unless_damaged(
  checkpoints: TeamsChannelCheckpointRepository,
  ctx: TenantContext,
  team_id: string,
  channel_id: string,
): ReturnType<TeamsChannelCheckpointRepository['load_head']> {
  try {
    return await checkpoints.load_head(ctx, team_id, channel_id);
  } catch (err) {
    // A newer format is not damage: its read may still resume under a newer Atlas.
    if (err instanceof UnreadableContentError) return undefined;
    throw err;
  }
}
