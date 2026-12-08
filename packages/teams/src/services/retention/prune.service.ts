import { inject, injectable } from 'inversify';
import type {
  OwnerLeasePort,
  ReadableSnapshotSummaries,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TeamsChannelCheckpointRepository,
  TeamsChannelShardRepository,
  TeamsIndexRepository,
  TeamsSnapshotIndex,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  OWNER_LEASE_TOKEN,
  TEAMS_CHANNEL_CHECKPOINT_REPOSITORY_TOKEN,
  TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN,
  TEAMS_INDEX_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { run_owner_deletion } from '@wisecom/atlas-core/services/deletion/shared/leased-owner-deletion';
import {
  complete_snapshot_prune_target,
  type PrunableSnapshot,
} from '@wisecom/atlas-core/services/retention/complete-snapshot-prune-target';
import type {
  RetainableSnapshotSummary,
  SnapshotPruneTarget,
} from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import { prune_owner_snapshots } from '@wisecom/atlas-core/services/retention/snapshot-prune-run';
import { summarize_manifest_object_lock } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import { TeamContentReferenceScan } from '@/services/retention/team-content-references';
import { TEAMS_KEYS, teams_shard_prefix_for } from '@/services/shared/storage-keys';
import { normalize_team_id } from '@/services/shared/team-id';

/**
 * Removes a team's snapshots older than a cut-off, and the channel shards, messages and hosted
 * contents no kept snapshot and no unfinished channel read references (issue #988).
 */
@injectable()
export class TeamsSnapshotPruneService implements SnapshotPruneUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(TEAMS_INDEX_REPOSITORY_TOKEN) private readonly _indexes: TeamsIndexRepository,
    @inject(TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN)
    private readonly _shards: TeamsChannelShardRepository,
    @inject(TEAMS_CHANNEL_CHECKPOINT_REPOSITORY_TOKEN)
    private readonly _checkpoints: TeamsChannelCheckpointRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Prunes one team under its lease, as a snapshot delete does, so it is refused with
   * `OwnerBusyError` while a backup holds it. See `prune_owner_snapshots`.
   */
  async prune_snapshots(
    tenant_id: string,
    team_id: string,
    options: SnapshotPruneOptions,
  ): Promise<SnapshotPruneResult> {
    const team = normalize_team_id(team_id);
    return run_owner_deletion(
      { tenant_factory: this._tenant_factory, leases: this._leases },
      tenant_id,
      { workload: 'teams', owner_id: team },
      (ctx, lease) => prune_owner_snapshots(this.prune_target(ctx, team), lease, options),
    );
  }

  private prune_target(
    ctx: TenantContext,
    team: string,
  ): SnapshotPruneTarget<PrunableSnapshot<TeamsSnapshotIndex>> {
    const scan = new TeamContentReferenceScan({
      ctx,
      team_id: team,
      shards: this._shards,
      checkpoints: this._checkpoints,
    });
    return complete_snapshot_prune_target({
      label: 'Teams',
      ctx,
      manifest_prefix: TEAMS_KEYS.manifest_prefix_for(team),
      content_prefixes: [teams_shard_prefix_for(team), TEAMS_KEYS.data_prefix_for(team)],
      list_summaries: () => this.list_summaries(ctx, team),
      read_manifest: async (key) => {
        const index = await this._indexes.read_index_at(ctx, key);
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
  private async list_summaries(
    ctx: TenantContext,
    team: string,
  ): Promise<ReadableSnapshotSummaries<RetainableSnapshotSummary>> {
    const listing = await this._indexes.list_by_team(ctx, team);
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
}
