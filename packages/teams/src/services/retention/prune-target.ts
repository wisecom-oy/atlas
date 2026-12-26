import type {
  ReadableSnapshotSummaries,
  TeamsChannelCheckpointRepository,
  TeamsChannelShardRepository,
  TeamsIndexRepository,
  TeamsSnapshotIndex,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  complete_snapshot_prune_target,
  type PrunableSnapshot,
} from '@wisecom/atlas-core/services/retention/complete-snapshot-prune-target';
import type {
  RetainableSnapshotSummary,
  SnapshotPruneTarget,
} from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import { summarize_manifest_object_lock } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import { TeamContentReferenceScan } from '@/services/retention/team-content-references';
import { TEAMS_KEYS, teams_shard_prefix_for } from '@/services/shared/storage-keys';

/** The repositories that decode what a team's prune reads. */
export interface TeamsPruneRepositories {
  readonly indexes: TeamsIndexRepository;
  readonly shards: TeamsChannelShardRepository;
  readonly checkpoints: TeamsChannelCheckpointRepository;
}

/** One team as the prune sees it, by its normalized id. */
export function teams_prune_target(
  ctx: TenantContext,
  { indexes, shards, checkpoints }: TeamsPruneRepositories,
  team: string,
): SnapshotPruneTarget<PrunableSnapshot<TeamsSnapshotIndex>> {
  const scan = new TeamContentReferenceScan({ ctx, team_id: team, shards, checkpoints });
  return complete_snapshot_prune_target({
    label: 'Teams',
    ctx,
    manifest_prefix: TEAMS_KEYS.manifest_prefix_for(team),
    content_prefixes: [teams_shard_prefix_for(team), TEAMS_KEYS.data_prefix_for(team)],
    list_summaries: () => list_index_summaries(ctx, indexes, team),
    read_manifest: async (key) => {
      const index = await indexes.read_index_at(ctx, key);
      return index === undefined
        ? undefined
        : { snapshot_id: index.snapshot_id, created_at: index.created_at, stored: index };
    },
    // Teams keeps no summary index: the indexes themselves are the listing.
    forget_rows: async () => undefined,
    references_of: (index) => scan.note_index(index),
    add_external_references: (references) => scan.add_to(references),
  });
}

/**
 * The team's snapshots as summary rows, read from the indexes. An index written by a newer
 * format counts as unreadable here: what it references is unknown to this release.
 */
async function list_index_summaries(
  ctx: TenantContext,
  indexes: TeamsIndexRepository,
  team: string,
): Promise<ReadableSnapshotSummaries<RetainableSnapshotSummary>> {
  const listing = await indexes.list_by_team(ctx, team);
  return {
    summaries: listing.indexes.map((index) => {
      // The applied retention lets a dry run predict what Object Lock keeps (#987).
      const object_lock = summarize_manifest_object_lock(index.object_lock);
      return {
        snapshot_id: index.snapshot_id,
        created_at: index.created_at,
        manifest_key: TEAMS_KEYS.manifest_key(team, index.snapshot_id),
        entry_count: index.channels.length,
        total_size_bytes: index.totals.size_bytes,
        ...(object_lock ? { object_lock } : {}),
      };
    }),
    unreadable_keys: [...listing.unreadable_keys, ...listing.unsupported_keys],
  };
}
