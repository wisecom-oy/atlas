import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type {
  TeamsChannelShard,
  TeamsChannelShardRepository,
  TeamsConnector,
  TeamsIndexRepository,
  TeamsThread,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  ConfigError,
  NotFoundError,
  UnreadableContentError,
  UnreadableObjectsError,
} from '@wisecom/atlas-types';
import { stub_encrypted_object_store } from '@wisecom/atlas-types/testing/tenant-context/stub-encrypted-object-store';
import { TeamsCatalogService } from '@/services/catalog/catalog.service';
import { message_ref, put_blob, put_message, stub_save_context, TEAM } from '../save/save-harness';
import { channel_entry, channel_shard, snapshot_index } from '../save/save-service-harness';

const SNAPSHOT = 'teams-snap-2000-bbbbbb';
const store = stub_encrypted_object_store();

/** A channel with `count` threads; thread 2 is deleted with a kept version and an image. */
function channel_fixture(count: number) {
  const bucket = new Map<string, Buffer>();
  const threads: Record<string, TeamsThread> = {};
  for (let index = 0; index < count; index++) {
    const root_id = String(1_700_000_000_000 + index * 1000);
    const root = put_message(bucket, store, `msg/${root_id}`, {
      id: root_id,
      createdDateTime: '2025-01-01T00:00:00Z',
    });
    const reply_id = String(Number(root_id) + 1);
    const reply = put_message(bucket, store, `msg/${reply_id}`, {
      id: reply_id,
      createdDateTime: '2025-01-01T00:00:01Z',
    });
    threads[root_id] = { root: message_ref(root), replies: { [reply_id]: message_ref(reply) } };
  }
  const image = put_blob(bucket, store, 'hosted/img-1', 'PNGDATA');
  const kept = put_message(bucket, store, 'msg/kept', {
    id: 'deleted-root',
    body: { content: 'last live text' },
  });
  const tomb = put_message(bucket, store, 'msg/tomb', {
    id: 'deleted-root',
    deletedDateTime: '2025-02-01T00:00:00Z',
  });
  threads['1600000000000'] = {
    root: message_ref(tomb, {
      deleted_at: '2025-02-01T00:00:00Z',
      kept: { ...kept, hosted: { h1: { ...image, content_type: 'image/png' } } },
    }),
    replies: {},
    deleted_at: '2025-02-01T00:00:00Z',
  };
  const shard = channel_shard('channel-1', 'General', threads);
  return { bucket, shard };
}

function service_for(bucket: Map<string, Buffer>, load: TeamsChannelShardRepository['load']) {
  const connector = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error('no Graph request is expected');
      },
    },
  ) as TeamsConnector;
  return new TeamsCatalogService(
    {
      create_readonly: vi.fn(async () => stub_save_context(store, bucket)),
    } as unknown as TenantContextFactory,
    connector,
    {
      find_by_snapshot: vi.fn(async () => snapshot_index([channel_entry('channel-1', 'General')])),
    } as unknown as TeamsIndexRepository,
    { load } as unknown as TeamsChannelShardRepository,
  );
}

function rig(count: number) {
  const { bucket, shard } = channel_fixture(count);
  const service = service_for(
    bucket,
    vi.fn(async () => shard as TeamsChannelShard),
  );
  return { service, bucket, shard };
}

describe('TeamsCatalogService.read_channel_page', () => {
  it('pages through every thread exactly once, oldest root first', async () => {
    const { service, shard } = rig(7);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await service.read_channel_page('tenant', TEAM, SNAPSHOT, 'channel-1', {
        cursor,
        limit: 3,
      });
      seen.push(...page.threads.map((thread) => thread.root_id));
      cursor = page.next_cursor;
      pages++;
    } while (cursor !== undefined);

    expect(pages).toBe(3);
    expect(seen).toEqual(Object.keys(shard.threads).sort((a, b) => Number(a) - Number(b)));
  });

  it('returns each message as save writes it, a deleted root as its kept version', async () => {
    const { service } = rig(1);

    const page = await service.read_channel_page('tenant', TEAM, SNAPSHOT, 'channel-1');

    expect(page.next_cursor).toBeUndefined();
    expect(page.threads[0]).toEqual({
      root_id: '1600000000000',
      deleted_at: '2025-02-01T00:00:00Z',
      root: {
        id: '1600000000000',
        deleted_at: '2025-02-01T00:00:00Z',
        kept_version: true,
        message: { id: 'deleted-root', body: { content: 'last live text' } },
        hosted: [{ id: 'h1', content_type: 'image/png' }],
        hosted_missing: [],
      },
      replies: [],
    });
    expect(page.threads[1]?.replies.map((reply) => reply.id)).toEqual(['1700000000001']);
  });

  it('names a damaged reply and returns the rest of the page as the partial result', async () => {
    const { service, bucket } = rig(2);
    bucket.set('msg/1700000000001', Buffer.from('tampered'));

    const err = await service
      .read_channel_page('tenant', TEAM, SNAPSHOT, 'channel-1', { limit: 2 })
      .catch((reason: unknown) => reason);

    expect(err).toBeInstanceOf(UnreadableObjectsError);
    const unreadable = err as UnreadableObjectsError<{
      threads: { root_id: string; replies: unknown[] }[];
      next_cursor?: string;
    }>;
    expect(unreadable.unreadable_keys).toEqual(['msg/1700000000001']);
    expect(unreadable.partial_result?.threads.map((thread) => thread.root_id)).toEqual([
      '1600000000000',
      '1700000000000',
    ]);
    expect(unreadable.partial_result?.threads[1]?.replies).toEqual([]);
    expect(unreadable.partial_result?.next_cursor).toBeDefined();
  });

  it('names the key of a damaged channel shard', async () => {
    const { bucket } = channel_fixture(1);
    const service = service_for(
      bucket,
      vi.fn(async () => {
        throw new UnreadableContentError('The Teams channel shard at shard/channel-1 is corrupt');
      }),
    );

    const err = await service
      .read_channel_page('tenant', TEAM, SNAPSHOT, 'channel-1')
      .catch((reason: unknown) => reason);

    expect(err).toBeInstanceOf(UnreadableObjectsError);
    expect((err as UnreadableObjectsError).unreadable_keys).toEqual(['shard/channel-1']);
  });

  it('rejects an unknown channel with NotFoundError and a bad limit before reading storage', async () => {
    const { service } = rig(1);
    await expect(
      service.read_channel_page('tenant', TEAM, SNAPSHOT, 'channel-9'),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      service.read_channel_page('tenant', TEAM, SNAPSHOT, 'channel-1', { limit: 0 }),
    ).rejects.toBeInstanceOf(ConfigError);
  });
});

describe('TeamsCatalogService.read_hosted_content', () => {
  it('returns the hosted content of the version a reader is shown', async () => {
    const { service } = rig(1);

    const hosted = await service.read_hosted_content(
      'tenant',
      TEAM,
      SNAPSHOT,
      'channel-1',
      '1600000000000',
      'h1',
    );

    expect(hosted).toMatchObject({ message_id: '1600000000000', content_type: 'image/png' });
    expect(hosted.content.toString()).toBe('PNGDATA');
  });

  it('finds a reply by its own ID, and says when content was never captured', async () => {
    const { service, shard } = rig(1);
    const thread = shard.threads['1700000000000'];
    if (thread === undefined) throw new Error('fixture');
    (thread.replies as Record<string, unknown>)['1700000000001'] = {
      ...thread.replies['1700000000001'],
      hosted_missing: ['h-lost'],
    };

    await expect(
      service.read_hosted_content('tenant', TEAM, SNAPSHOT, 'channel-1', '1700000000001', 'h-lost'),
    ).rejects.toThrow(/was not captured by the backup/);
    await expect(
      service.read_hosted_content('tenant', TEAM, SNAPSHOT, 'channel-1', 'no-such-message', 'h1'),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
