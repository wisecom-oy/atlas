import { return_or_raise_partial } from '@wisecom/atlas-core/services/shared/stored-objects/unreadable-object-report';
import {
  NotFoundError,
  UnreadableContentError,
  UnreadableObjectsError,
} from '@wisecom/atlas-types';
import { inject, injectable } from 'inversify';
import type {
  TeamsCatalogUseCase,
  TeamsChannelPage,
  TeamsChannelPageOptions,
  TeamsChannelShard,
  TeamsChannelShardRepository,
  TeamsStoredHostedContent,
  TeamsConnector,
  TeamsGraphResource,
  TeamsIndexRepository,
  TeamsSnapshotListing,
  TeamsThreadListing,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN,
  TEAMS_CONNECTOR_TOKEN,
  TEAMS_INDEX_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { normalize_team_id } from '@/services/shared/team-id';
import { encode_cursor, page_window, select_page } from '@/services/catalog/channel-page-cursor';
import { read_stored_hosted_content } from '@/services/catalog/stored-hosted-read';
import { read_threads } from '@/services/catalog/stored-thread-read';

@injectable()
export class TeamsCatalogService implements TeamsCatalogUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(TEAMS_CONNECTOR_TOKEN) private readonly _connector: TeamsConnector,
    @inject(TEAMS_INDEX_REPOSITORY_TOKEN) private readonly _indexes: TeamsIndexRepository,
    @inject(TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN)
    private readonly _shards: TeamsChannelShardRepository,
  ) {}

  /** Lists the teams in the tenant as Graph reports them. */
  async list_teams(tenant_id: string): Promise<TeamsGraphResource[]> {
    return this._connector.list_teams(tenant_id);
  }

  /** Lists the snapshot indexes recorded for a team, newest first, and any that could not be read. */
  async list_teams_snapshots(tenant_id: string, team_id: string): Promise<TeamsSnapshotListing> {
    return this.with_readonly_ctx(tenant_id, (ctx) =>
      this._indexes.list_by_team(ctx, normalize_team_id(team_id)),
    );
  }

  /** Lists every thread of one snapshot, flattened across its channels. */
  async list_snapshot_threads(
    tenant_id: string,
    team_id: string,
    snapshot_id: string,
  ): Promise<TeamsThreadListing[]> {
    return this.with_readonly_ctx(tenant_id, async (ctx) => {
      const index = await this._indexes.find_by_snapshot(
        ctx,
        normalize_team_id(team_id),
        snapshot_id,
      );
      if (index === undefined) {
        throw new NotFoundError(`Teams snapshot ${snapshot_id} not found for team ${team_id}`);
      }
      const per_channel = await Promise.all(
        index.channels.map(async (channel) => {
          const shard = await this._shards.load(ctx, channel.shard_key);
          return Object.entries(shard.threads).map(([root_id, thread]) => ({
            ...thread,
            channel_id: channel.channel_id,
            root_id,
          }));
        }),
      );
      return per_channel.flat();
    });
  }

  /** Reads one page of a channel's threads from a snapshot, in a stable order by root ID. */
  async read_channel_page(
    tenant_id: string,
    team_id: string,
    snapshot_id: string,
    channel_id: string,
    options: TeamsChannelPageOptions = {},
  ): Promise<TeamsChannelPage> {
    // Validated before storage is touched, so a bad cursor or limit costs nothing.
    const window = page_window(snapshot_id, channel_id, options);
    return this.with_readonly_ctx(tenant_id, async (ctx) => {
      const shard = await this.load_channel_shard(ctx, team_id, snapshot_id, channel_id);
      const { page, has_more } = select_page(Object.keys(shard.threads), window);
      const read = await read_threads(
        ctx,
        page.flatMap((root_id) => {
          const thread = shard.threads[root_id];
          return thread === undefined ? [] : [[root_id, thread] as const];
        }),
      );
      const last = page.at(-1);
      const result: TeamsChannelPage = {
        snapshot_id,
        channel_id,
        threads: read.threads,
        ...(has_more && last !== undefined
          ? { next_cursor: encode_cursor(snapshot_id, channel_id, last) }
          : {}),
      };
      return return_or_raise_partial(read.unreadable_keys, result);
    });
  }

  /** Reads one captured hosted content of a stored message. */
  async read_hosted_content(
    tenant_id: string,
    team_id: string,
    snapshot_id: string,
    channel_id: string,
    message_id: string,
    hosted_content_id: string,
  ): Promise<TeamsStoredHostedContent> {
    return this.with_readonly_ctx(tenant_id, async (ctx) => {
      const shard = await this.load_channel_shard(ctx, team_id, snapshot_id, channel_id);
      return read_stored_hosted_content(ctx, shard, snapshot_id, message_id, hosted_content_id);
    });
  }

  /**
   * Loads the shard of one channel of a snapshot. A damaged shard is reported by its key, as a
   * damaged message is, so a caller can name and quarantine it.
   */
  private async load_channel_shard(
    ctx: TenantContext,
    team_id: string,
    snapshot_id: string,
    channel_id: string,
  ): Promise<TeamsChannelShard> {
    const index = await this._indexes.find_by_snapshot(
      ctx,
      normalize_team_id(team_id),
      snapshot_id,
    );
    if (index === undefined) {
      throw new NotFoundError(`Teams snapshot ${snapshot_id} not found for team ${team_id}`);
    }
    const channel = index.channels.find((entry) => entry.channel_id === channel_id);
    if (channel === undefined) {
      throw new NotFoundError(`Channel ${channel_id} not found in Teams snapshot ${snapshot_id}`);
    }
    try {
      return await this._shards.load(ctx, channel.shard_key);
    } catch (err) {
      if (err instanceof UnreadableContentError && !(err instanceof UnreadableObjectsError)) {
        throw new UnreadableObjectsError(
          'The channel shard could not be read',
          [channel.shard_key],
          {
            cause: err,
          },
        );
      }
      throw err;
    }
  }

  private async with_readonly_ctx<T>(
    tenant_id: string,
    read: (ctx: TenantContext) => Promise<T>,
  ): Promise<T> {
    const ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      return await read(ctx);
    } finally {
      ctx.destroy();
    }
  }
}
