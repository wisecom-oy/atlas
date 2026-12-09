import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type {
  TeamsChannelShardRepository,
  TeamsConnector,
  TeamsSnapshotIndex,
} from '@wisecom/atlas-types';
import { NotFoundError, UnreadableObjectsError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3TeamsIndexRepository } from '@/adapters/s3-teams-index-repository.adapter';
import { TeamsCatalogService } from '@/services/catalog/catalog.service';
import { TEAMS_KEYS } from '@/services/shared/storage-keys';

/** Issue #1098: one Teams snapshot is read by its index key, never through the team's listing. */

const TEAM = 'a1b2c3d4-e5f6-4789-8abc-0123456789ab';
const OTHER_TEAM = 'b1b2c3d4-e5f6-4789-8abc-0123456789ab';

function snapshot_id(epoch: number): string {
  return `teams-snap-${epoch}-abc`;
}

function index_key(epoch: number, team_id = TEAM): string {
  return TEAMS_KEYS.manifest_key(team_id, snapshot_id(epoch));
}

function snapshot_index(epoch: number, team_id = TEAM): TeamsSnapshotIndex {
  return {
    id: `${team_id}-${snapshot_id(epoch)}`,
    format_version: 1,
    tenant_id: 'tenant-1',
    team_id,
    snapshot_id: snapshot_id(epoch),
    created_at: new Date(epoch),
    team: { id: team_id },
    members: [],
    channels: [
      {
        channel_id: `channel-${epoch}`,
        shard_key: `teams/shards/${team_id}/channel-${epoch}/s.json`,
        shard_checksum: 'c',
        thread_count: 1,
        message_count: 2,
        size_bytes: 10,
      },
    ],
    totals: { thread_count: 1, message_count: 2, size_bytes: 10 },
  } as unknown as TeamsSnapshotIndex;
}

/** Three snapshots of the team and one of another, in encrypted storage, with reads counted. */
async function rig() {
  const harness = in_memory_tenant_context();
  const repo = new S3TeamsIndexRepository();
  for (const epoch of [1000, 2000, 3000]) await repo.save(harness.ctx, snapshot_index(epoch));
  await repo.save(harness.ctx, snapshot_index(4000, OTHER_TEAM));
  const gets = vi.spyOn(harness.ctx.storage, 'get');
  const no_graph = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error('no Graph request is expected');
      },
    },
  ) as TeamsConnector;
  const service = new TeamsCatalogService(
    tenant_factory_for(harness.ctx),
    no_graph,
    repo,
    {} as TeamsChannelShardRepository,
  );
  return { harness, service, gets };
}

function flip_last_byte(harness: ReturnType<typeof in_memory_tenant_context>, key: string): void {
  const bytes = Buffer.from(harness.raw(key)!);
  bytes[bytes.length - 1]! ^= 0xff;
  harness.set_raw(key, bytes);
}

describe('TeamsCatalogService.get_teams_snapshot (#1098)', () => {
  it('returns the index list_teams_snapshots returns for that ID, reading only its key', async () => {
    const { service, gets } = await rig();
    const listed = await service.list_teams_snapshots('tenant-1', TEAM);
    gets.mockClear();

    const read = await service.get_teams_snapshot('tenant-1', TEAM, snapshot_id(2000));

    expect(read).toEqual(listed.indexes.find((i) => i.snapshot_id === snapshot_id(2000)));
    expect(gets.mock.calls).toEqual([[index_key(2000)]]);
  });

  it.each([
    ['an unknown ID', snapshot_id(9000)],
    ['a snapshot of another team', snapshot_id(4000)],
  ])('rejects %s with NotFoundError', async (_label, id) => {
    const { service } = await rig();

    await expect(service.get_teams_snapshot('tenant-1', TEAM, id)).rejects.toThrow(NotFoundError);
  });

  it('rejects a missing snapshot with NotFoundError without reading a damaged index', async () => {
    const { harness, service, gets } = await rig();
    flip_last_byte(harness, index_key(3000));

    await expect(
      service.get_teams_snapshot('tenant-1', TEAM, snapshot_id(9000)),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(gets).not.toHaveBeenCalled();
  });

  it.each(['', '..', `../${OTHER_TEAM}/x`])(
    'refuses snapshot ID %j before reading storage',
    async (id) => {
      const { service, gets } = await rig();

      await expect(service.get_teams_snapshot('tenant-1', TEAM, id)).rejects.toThrow(
        'Invalid storage key segment',
      );
      expect(gets).not.toHaveBeenCalled();
    },
  );

  it('names an index that fails to decrypt in UnreadableObjectsError', async () => {
    const { harness, service } = await rig();
    flip_last_byte(harness, index_key(2000));

    const read = service.get_teams_snapshot('tenant-1', TEAM, snapshot_id(2000));

    await expect(read).rejects.toThrow(UnreadableObjectsError);
    await expect(read).rejects.toMatchObject({ unreadable_keys: [index_key(2000)] });
  });

  it('names an index whose body belongs to another snapshot in UnreadableObjectsError', async () => {
    const { harness, service } = await rig();
    const key = index_key(3000);
    const body = Buffer.from(JSON.stringify(snapshot_index(1000)));
    harness.set_raw(key, harness.ctx.encrypt(body, key));

    const read = service.get_teams_snapshot('tenant-1', TEAM, snapshot_id(3000));

    await expect(read).rejects.toThrow(UnreadableObjectsError);
    await expect(read).rejects.toMatchObject({ unreadable_keys: [key] });
  });

  it.each<[string, (service: TeamsCatalogService, snapshot: string) => Promise<unknown>]>([
    [
      'read_channel_page',
      (service, snapshot) => service.read_channel_page('tenant-1', TEAM, snapshot, 'channel-3000'),
    ],
    [
      'read_hosted_content',
      (service, snapshot) =>
        service.read_hosted_content('tenant-1', TEAM, snapshot, 'channel-3000', 'm1', 'h1'),
    ],
    [
      'list_snapshot_threads',
      (service, snapshot) => service.list_snapshot_threads('tenant-1', TEAM, snapshot),
    ],
  ])('names a damaged index by its key when %s reaches it', async (_name, read_with) => {
    const { harness, service } = await rig();
    const key = index_key(3000);
    harness.set_raw(key, harness.ctx.encrypt(Buffer.from('{"format_version":1}'), key));

    const read = read_with(service, snapshot_id(3000));

    await expect(read).rejects.toThrow(UnreadableObjectsError);
    await expect(read).rejects.toMatchObject({ unreadable_keys: [key] });
  });

  it('reads one snapshot while another of the same team is damaged', async () => {
    const { harness, service } = await rig();
    flip_last_byte(harness, index_key(3000));

    const read = await service.get_teams_snapshot('tenant-1', TEAM, snapshot_id(1000));

    expect(read.snapshot_id).toBe(snapshot_id(1000));
  });
});
