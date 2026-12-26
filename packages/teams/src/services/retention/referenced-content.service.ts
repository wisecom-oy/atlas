import { inject, injectable } from 'inversify';
import type {
  ReferencedContentQuery,
  ReferencedContentResult,
  ReferencedContentUseCase,
  TenantContextFactory,
  TeamsIndexRepository,
  TeamsChannelShardRepository,
  TeamsChannelCheckpointRepository,
} from '@wisecom/atlas-types';
import {
  TEAMS_INDEX_REPOSITORY_TOKEN,
  TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN,
  TEAMS_CHANNEL_CHECKPOINT_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { find_referenced_content } from '@wisecom/atlas-core/services/retention/referenced-content-query';
import { normalize_team_id } from '@/services/shared/team-id';
import { teams_prune_target } from '@/services/retention/prune-target';

/** Reports which of a team's content objects its stored snapshots reference (issue #1150). */
@injectable()
export class TeamsReferencedContentService implements ReferencedContentUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(TEAMS_INDEX_REPOSITORY_TOKEN) private readonly _indexes: TeamsIndexRepository,
    @inject(TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN)
    private readonly _shards: TeamsChannelShardRepository,
    @inject(TEAMS_CHANNEL_CHECKPOINT_REPOSITORY_TOKEN)
    private readonly _checkpoints: TeamsChannelCheckpointRepository,
  ) {}

  /** Decides from the references this workload's prune keeps content for; reads only. */
  async find_referenced_content(
    tenant_id: string,
    owner_id: string,
    query: ReferencedContentQuery,
  ): Promise<ReferencedContentResult> {
    const owner = normalize_team_id(owner_id);
    return find_referenced_content(this._tenant_factory, tenant_id, query, (ctx) =>
      teams_prune_target(
        ctx,
        { indexes: this._indexes, shards: this._shards, checkpoints: this._checkpoints },
        owner,
      ),
    );
  }
}
