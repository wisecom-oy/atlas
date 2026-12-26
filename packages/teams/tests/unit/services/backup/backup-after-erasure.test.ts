import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import {
  ALL_ITEMS,
  back_up_after_killed_erasures,
  back_up_with_retained_head,
} from '@wisecom/atlas-types/testing/tenant-context/erased-owner-drill';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { S3TeamsChannelCheckpointRepository } from '@/adapters/s3-teams-channel-checkpoint-repository.adapter';
import { S3TeamsChannelCursorRepository } from '@/adapters/s3-teams-channel-cursor-repository.adapter';
import { S3TeamsChannelShardRepository } from '@/adapters/s3-teams-channel-shard-repository.adapter';
import { S3TeamsIndexRepository } from '@/adapters/s3-teams-index-repository.adapter';
import { TeamsBackupService } from '@/services/backup/backup.service';
import { TeamsDeletionService } from '@/services/deletion/deletion.service';
import { CHANNEL_WITH_EMAIL, make_connector } from './channel-backup-processor-harness';
import { message } from './thread-store-harness';

/**
 * Issue #1154: Object Lock kept the newest index through a team deletion. The next backup carried
 * its channel over, although the deletion had removed the messages and shards behind it.
 */
const TENANT = '00000000-0000-0000-0000-0000000000a1';
const TEAM = '00000000-0000-0000-0000-000000000042';

function rig() {
  const bucket = versioned_tenant_bucket(TENANT);
  const messages: string[] = [];
  const delta_reads: (string | undefined)[] = [];
  const changes_since = (since: number) =>
    messages.slice(since).map((id) => ({ root: message(id), deleted: false }));
  const connector = make_connector({
    get_team: async () => ({ id: TEAM, displayName: 'Team' }),
    list_team_members: async () => [],
    list_channels: async () => [CHANNEL_WITH_EMAIL],
    list_channel_messages_page: async () => ({ roots: changes_since(0) }),
    fetch_message_delta_page: async (_channel, url) => {
      delta_reads.push(url);
      const since = url === undefined ? 0 : Number(url.split(':')[1]);
      return { roots: changes_since(since), delta_link: `link:${messages.length}` };
    },
  });
  const indexes = new S3TeamsIndexRepository();
  const shards = new S3TeamsChannelShardRepository();
  const { leases } = stub_owner_leases();
  const backups = new TeamsBackupService(
    bucket.factory,
    connector,
    indexes,
    shards,
    new S3TeamsChannelCursorRepository(),
    new S3TeamsChannelCheckpointRepository(),
    leases,
  );
  const deletion = new TeamsDeletionService(bucket.factory, leases);
  return {
    bucket,
    delta_reads,
    add_item: (id: string) => void messages.push(id),
    back_up: async (force_full = false) => {
      vi.advanceTimersByTime(1000);
      const result = await backups.backup_team(TENANT, TEAM, { force_full });
      return result.snapshot?.snapshot_id;
    },
    erase: () => deletion.delete_team_data(TENANT, TEAM),
    delete_snapshot: (id: string) => deletion.delete_snapshot(TENANT, TEAM, id),
    restorable: async () => {
      const { index } = await indexes.find_latest_readable(bucket.ctx, TEAM);
      const found: string[] = [];
      for (const channel of index?.channels ?? []) {
        const shard = await shards.load(bucket.ctx, channel.shard_key).catch(() => undefined);
        for (const [id, thread] of Object.entries(shard?.threads ?? {})) {
          if (await bucket.storage.exists(thread.root.storage_key)) found.push(id);
        }
      }
      return found.sort();
    },
  };
}

// Snapshots are ordered by the time in their id, so every run gets a second of its own.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a Teams backup after a team deletion that kept the newest index', () => {
  it('reads every channel in full, and its snapshot holds every message', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    expect(await h.erase()).toMatchObject({ retained_manifests: 1, deleted_manifests: 1 });

    expect(await h.back_up()).toBeDefined();

    expect(h.delta_reads.at(-1)).toBeUndefined();
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('resumes again on the run after the full one', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.back_up();

    expect(await h.back_up()).toBeUndefined();

    expect(h.delta_reads.at(-1)).toBe('link:4');
  });

  it('reads in full again when the snapshot written after the deletion is deleted', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.delete_snapshot((await h.back_up()) ?? '');

    await h.back_up();

    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('holds every message after a deletion killed at any write', async () => {
    const runs = await back_up_after_killed_erasures(rig);

    expect(runs.length).toBeGreaterThan(3);
    expect(runs.filter((run) => run.restorable.join() !== ALL_ITEMS.join())).toEqual([]);
  });
});

describe('a forced full Teams backup of an unchanged team', () => {
  it('writes a new snapshot that holds every message', async () => {
    const h = rig();
    const first = await back_up_with_retained_head(h);

    const forced = await h.back_up(true);

    expect(forced).toBeDefined();
    expect(forced).not.toBe(first);
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });
});
