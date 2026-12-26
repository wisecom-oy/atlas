import { vi, type Mock } from 'vitest';
import type {
  ChannelRef,
  FailedItemLedger,
  TeamsChannelCursor,
  TeamsChannelShard,
  TeamsConnector,
  TeamsChannelCursorRepository,
  TeamsChannelShardRepository,
  TeamsGraphResource,
  TeamsIndexRepository,
  TeamsSnapshotIndex,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { InMemoryTeamsChannelCheckpointRepository } from '@wisecom/atlas-types/testing/in-memory-teams-channel-checkpoint-repository';
import { TeamsBackupService } from '@/services/backup/backup.service';
import type { ChannelBackupOutput } from '@/services/backup/channel-backup-processor';
import {
  stub_owner_leases,
  type StubOwnerLeases,
} from '@wisecom/atlas-types/testing/stub-owner-leases';

export const TEAM_ID = 'aaaaaaaa-1111-2222-3333-444444444444';
export const TENANT_ID = '00000000-0000-0000-0000-000000000001';

/** A backup output for one channel with an empty shard. Overrides replace any field. */
export function channel_output(
  id: string,
  overrides: Partial<ChannelBackupOutput> = {},
): ChannelBackupOutput {
  return {
    shard: {
      format_version: 1,
      team_id: TEAM_ID,
      channel_id: id,
      channel: { id },
      members: [],
      tabs: [],
      read_mode: 'full',
      threads: {},
    },
    reused_entry: undefined,
    next_link: `link-${id}`,
    interrupted: false,
    failed_roots: {},
    hosted_recheck: {},
    errors: [],
    warnings: [],
    resumed_from_checkpoint: false,
    checkpoint: undefined,
    ...overrides,
  };
}

export interface PortOptions {
  readonly team?: TeamsGraphResource;
  /** Channels Graph lists for the team. Defaults to channel-1 and channel-2. */
  readonly channels?: TeamsGraphResource[];
  /** Channels Graph answers for when read by id. Any other id answers 404. */
  readonly existing_channel_ids?: readonly string[];
  readonly previous?: TeamsSnapshotIndex;
  readonly unsupported_keys?: string[];
  readonly unreadable_keys?: string[];
  readonly cursors?: Record<string, TeamsChannelCursor>;
  readonly shards?: Record<string, TeamsChannelShard>;
  readonly failed_roots?: FailedItemLedger;
}

export interface Ports {
  readonly service: TeamsBackupService;
  /** Write and read calls in the order they happened: shard, index, cursor. */
  readonly order: string[];
  readonly connector: {
    get_team: Mock;
    list_team_members: Mock;
    list_channels: Mock;
    channel_exists: Mock;
  };
  readonly indexes: { find_latest_readable: Mock; save: Mock };
  readonly shards: { load: Mock; save: Mock };
  readonly cursors: { load: Mock; save: Mock };
  /** The team lease the service takes, for asserting when it is taken, checked and released. */
  readonly leases: StubOwnerLeases;
}

/** Builds the service with in-memory ports. Only the connector's team and channel calls are stubbed. */
export function make_ports(options: PortOptions = {}): Ports {
  const order: string[] = [];
  const leases = stub_owner_leases();
  const tenant_ctx = {
    storage: { exists: async () => false },
    destroy: vi.fn(),
  } as unknown as TenantContext;
  const factory = { create: vi.fn(async () => tenant_ctx) } as unknown as TenantContextFactory;
  const connector = {
    get_team: vi.fn(async () => options.team ?? { id: TEAM_ID, displayName: 'Team' }),
    list_team_members: vi.fn(async () => []),
    list_channels: vi.fn(
      async () => options.channels ?? [{ id: 'channel-1' }, { id: 'channel-2' }],
    ),
    channel_exists: vi.fn(
      async (channel: ChannelRef) =>
        options.existing_channel_ids?.includes(channel.channel_id) === true,
    ),
  };
  const indexes = {
    find_latest_readable: vi.fn(async () => ({
      index: options.previous,
      unreadable_keys: options.unreadable_keys ?? [],
      unsupported_keys: options.unsupported_keys ?? [],
    })),
    save: vi.fn(async (_ctx: unknown, index: TeamsSnapshotIndex) => {
      order.push('index');
      return index;
    }),
  };
  const shards = {
    load: vi.fn(async (_ctx: unknown, key: string) => options.shards?.[key]),
    save: vi.fn(async (_ctx: unknown, shard: TeamsChannelShard) => {
      order.push(`shard:${shard.channel_id}`);
      return { storage_key: `shard-${shard.channel_id}`, checksum: 'sum', size_bytes: 1 };
    }),
  };
  const cursors = {
    load: vi.fn(
      async (_ctx: unknown, _team: string, channel_id: string) => options.cursors?.[channel_id],
    ),
    save: vi.fn(async (_ctx: unknown, cursor: TeamsChannelCursor) => {
      order.push(`cursor:${cursor.channel_id}`);
      return cursor;
    }),
  };
  const service = new TeamsBackupService(
    factory,
    connector as unknown as TeamsConnector,
    indexes as unknown as TeamsIndexRepository,
    shards as unknown as TeamsChannelShardRepository,
    cursors as unknown as TeamsChannelCursorRepository,
    new InMemoryTeamsChannelCheckpointRepository(),
    leases.leases,
  );
  return { service, order, connector, indexes, shards, cursors, leases };
}
