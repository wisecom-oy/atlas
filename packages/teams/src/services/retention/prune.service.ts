import { inject, injectable } from 'inversify';
import type {
  OwnerLeasePort,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TeamsChannelCheckpointRepository,
  TeamsChannelShardRepository,
  TeamsIndexRepository,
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
import { prune_owner_snapshots } from '@wisecom/atlas-core/services/retention/snapshot-prune-run';
import { teams_prune_target } from '@/services/retention/prune-target';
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
    const repositories = {
      indexes: this._indexes,
      shards: this._shards,
      checkpoints: this._checkpoints,
    };
    return run_owner_deletion(
      { tenant_factory: this._tenant_factory, leases: this._leases },
      tenant_id,
      { workload: 'teams', owner_id: team },
      (ctx, lease) =>
        prune_owner_snapshots(teams_prune_target(ctx, repositories, team), lease, options),
    );
  }
}
