import { describe, expect, it, vi } from 'vitest';
import { type HeldOwnerLease, type TeamsSnapshotIndex } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { S3TeamsIndexRepository } from '@/adapters/s3-teams-index-repository.adapter';
import { TEAMS_KEYS } from '@/services/shared/storage-keys';

const TEAM = '00000000-0000-0000-0000-000000000001';
const ROOT = TEAMS_KEYS.manifest_root_prefix();
const PREFIX = TEAMS_KEYS.manifest_prefix_for(TEAM);
const SUMMARY_KEY = TEAMS_KEYS.snapshot_summary_key(TEAM);

function index(epoch: number): TeamsSnapshotIndex {
  const snapshot_id = `teams-snap-${epoch}-aaaaaa`;
  return {
    id: snapshot_id,
    format_version: 1,
    tenant_id: 'fixture',
    team_id: TEAM,
    snapshot_id,
    created_at: new Date(epoch),
    team: { id: TEAM },
    members: [],
    channels: [],
    totals: { thread_count: 0, message_count: 0, size_bytes: epoch },
  };
}

function harness() {
  const { ctx, remove } = in_memory_tenant_context();
  const storage = ctx.storage;
  const read = storage.get_with_etag;
  const get_with_etag = vi.spyOn(storage, 'get_with_etag');
  const list_key_pages = vi.fn(async function* (prefix: string, delimiter?: string) {
    if (prefix === ROOT && delimiter === '/') {
      yield { common_prefixes: [PREFIX], keys: [] };
    } else {
      const keys = await Promise.all(
        (await storage.list(prefix)).map(async (key) => ({
          key,
          etag: (await read(key)).etag,
        })),
      );
      yield { common_prefixes: [], keys };
    }
  });
  const paged = { ...ctx, storage: { ...storage, list_key_pages } };
  const lease: HeldOwnerLease = {
    storage_key: 'lease',
    assert_held: vi.fn(),
    release: async () => {},
  };
  const repo = new S3TeamsIndexRepository();
  return { ctx: paged, repo, lease, get_with_etag, remove, list_key_pages };
}

describe('Teams tenant snapshot summaries', () => {
  it('uses only the encrypted summary object when all the listed ETags match', async () => {
    const { ctx, repo, lease, get_with_etag, list_key_pages } = harness();
    await repo.save(ctx, index(1000));
    await repo.save(ctx, index(2000));
    await repo.refresh_team_summary(ctx, TEAM, lease);
    get_with_etag.mockClear();

    const [team] = await Array.fromAsync(repo.stream_team_summaries(ctx));

    expect(team?.summaries.map((snapshot) => snapshot.size_bytes)).toEqual([2000, 1000]);
    expect(get_with_etag.mock.calls).toEqual([[SUMMARY_KEY]]);
    expect(list_key_pages).toHaveBeenCalledWith(ROOT, '/');
  });

  it('drops removed indexes and reports changed unreadable and unsupported indexes', async () => {
    const { ctx, repo, lease, get_with_etag, remove } = harness();
    for (const epoch of [1000, 2000, 3000, 4000]) await repo.save(ctx, index(epoch));
    await repo.refresh_team_summary(ctx, TEAM, lease);
    const key = (epoch: number) => TEAMS_KEYS.manifest_key(TEAM, index(epoch).snapshot_id);
    remove(key(1000));
    await ctx.storage.put(key(2000), Buffer.from('damaged'));
    await ctx.storage.put(
      key(3000),
      ctx.encrypt(Buffer.from(JSON.stringify({ ...index(3000), format_version: 2 })), key(3000)),
    );
    get_with_etag.mockClear();

    const [team] = await Array.fromAsync(repo.stream_team_summaries(ctx));

    expect(team?.summaries.map((snapshot) => snapshot.snapshot_id)).toEqual([
      index(4000).snapshot_id,
    ]);
    expect(team?.unreadable_keys).toEqual([key(2000)]);
    expect(team?.unsupported_keys).toEqual([key(3000)]);
    expect(get_with_etag.mock.calls).toEqual([[SUMMARY_KEY], [key(2000)], [key(3000)]]);
  });
});
