import { describe, expect, it, vi } from 'vitest';
import type { TeamsChannelShard, TenantContext } from '@wisecom/atlas-types';
import {
  RefusedWriteError,
  UnreadableContentError,
  UnsupportedFormatVersionError,
} from '@wisecom/atlas-types';
import { compute_content_digests } from '@wisecom/atlas-core/services/shared/stored-objects/content-digests';
import { canonical_json } from '@/services/shared/canonical-json';
import {
  stub_encrypted_object_store,
  type StubEncryptedObjectStore,
} from '@wisecom/atlas-types/testing/tenant-context/stub-encrypted-object-store';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { S3TeamsChannelShardRepository } from '@/adapters/s3-teams-channel-shard-repository.adapter';
import { teams_channel_shard_key } from '@/services/shared/storage-keys';
import { logger } from '@wisecom/atlas-core/utils/logger';

const TEAM = '00000000-0000-0000-0000-000000000001';
const CHANNEL = 'channel-1';

function shard(overrides: Partial<TeamsChannelShard> = {}): TeamsChannelShard {
  return {
    format_version: 1,
    team_id: TEAM,
    channel_id: CHANNEL,
    channel: { id: CHANNEL, displayName: 'General' },
    members: [],
    tabs: [],
    read_mode: 'full',
    threads: {},
    ...overrides,
  };
}

/** A context over an in-memory bucket. Keys are bound on encrypt and decrypt like the real adapter. */
function make_ctx(store: StubEncryptedObjectStore, bucket: Map<string, Buffer>) {
  const put = vi.fn(async (key: string, body: Buffer) => {
    bucket.set(key, body);
  });
  const ctx = {
    storage: {
      get: vi.fn(async (key: string) => {
        const body = bucket.get(key);
        if (body === undefined) throw Object.assign(new Error('not found'), { name: 'NoSuchKey' });
        return body;
      }),
      put,
      exists: vi.fn(async (key: string) => bucket.has(key)),
    },
    encrypt: (plaintext: Buffer) => store.encrypt(plaintext),
    decrypt: (payload: Buffer) => store.decrypt(payload),
    create_content_hmac: () => stub_tenant_create_content_hmac(),
  } as unknown as TenantContext;
  return { ctx, put };
}

/**
 * Stores a shard body under the content key the repository would give it, bypassing `save`, which
 * refuses a shard that `load` would reject. A bucket can still hold one from before that check.
 */
function plant_shard(
  ctx: TenantContext,
  store: StubEncryptedObjectStore,
  bucket: Map<string, Buffer>,
  body: TeamsChannelShard,
): string {
  const plaintext = Buffer.from(canonical_json(body));
  const { content_name } = compute_content_digests(ctx, plaintext);
  const key = teams_channel_shard_key(body.team_id, body.channel_id, content_name);
  bucket.set(key, store.encrypt(plaintext));
  return key;
}

describe('S3TeamsChannelShardRepository', () => {
  it('loads back the shard it saved, under the key the save returned', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();

    const ref = await repository.save(ctx, shard());

    expect(ref.storage_key.startsWith(`teams/shards/${TEAM}/${CHANNEL}/`)).toBe(true);
    await expect(repository.load(ctx, ref.storage_key)).resolves.toEqual(shard());
  });

  it('writes identical content once, so an unchanged channel adds no object', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx, put } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();

    const first = await repository.save(ctx, shard());
    const second = await repository.save(ctx, shard());

    expect(second.storage_key).toBe(first.storage_key);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('overwrites an existing object that is damaged, and warns with its key', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx, put } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    const first = await repository.save(ctx, shard());
    bucket.set(first.storage_key, Buffer.from('damaged in storage, long enough to hold a tag'));

    const second = await repository.save(ctx, shard());

    expect(second).toEqual(first);
    expect(put).toHaveBeenCalledTimes(2);
    await expect(repository.load(ctx, first.storage_key)).resolves.toEqual(shard());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(first.storage_key));
    warn.mockRestore();
  });

  it('never overwrites an existing object written by a newer format', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx, put } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    await repository.save(ctx, shard());
    ctx.decrypt = () => {
      throw new UnsupportedFormatVersionError('Unsupported content envelope version 2');
    };

    const save = repository.save(ctx, shard());

    await expect(save).rejects.toBeInstanceOf(UnsupportedFormatVersionError);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite when the existing object cannot be fetched', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx, put } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    await repository.save(ctx, shard());
    vi.mocked(ctx.storage.get).mockRejectedValueOnce(new Error('connection reset'));

    await expect(repository.save(ctx, shard())).rejects.toThrow('connection reset');
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('raises UnsupportedFormatVersionError when the envelope is from a newer format', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    const ref = await repository.save(ctx, shard());
    ctx.decrypt = () => {
      throw new UnsupportedFormatVersionError('Unsupported content envelope version 2');
    };

    const load = repository.load(ctx, ref.storage_key);

    await expect(load).rejects.toBeInstanceOf(UnsupportedFormatVersionError);
    await expect(load).rejects.not.toBeInstanceOf(UnreadableContentError);
  });

  it('raises UnreadableContentError for a shard copied under another channel key', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    const ref = await repository.save(ctx, shard());
    const content_name = ref.storage_key.split('/').at(-1) ?? '';
    const moved = teams_channel_shard_key(TEAM, 'channel-2', content_name);
    bucket.set(moved, bucket.get(ref.storage_key) ?? Buffer.alloc(0));

    await expect(repository.load(ctx, moved)).rejects.toBeInstanceOf(UnreadableContentError);
  });

  it('raises UnsupportedFormatVersionError for a newer shard, not UnreadableContentError', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    const newer_body = { ...shard(), format_version: 2 } as unknown as TeamsChannelShard;
    const newer_key = plant_shard(ctx, store, bucket, newer_body);

    const load = repository.load(ctx, newer_key);

    await expect(load).rejects.toBeInstanceOf(UnsupportedFormatVersionError);
    await expect(load).rejects.not.toBeInstanceOf(UnreadableContentError);
  });

  it('refuses to save a shard its own load would reject, and writes nothing', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx, put } = make_ctx(store, bucket);
    const malformed = shard({ threads: { 'root-1': { root: {}, replies: {} } } as never });

    const save = new S3TeamsChannelShardRepository().save(ctx, malformed);

    await expect(save).rejects.toBeInstanceOf(RefusedWriteError);
    await expect(save).rejects.toThrow('Nothing was written');
    expect(put).not.toHaveBeenCalled();
    expect(bucket.size).toBe(0);
  });

  it('raises UnreadableContentError naming the key for a shard whose thread root lacks storage_key (P1)', async () => {
    const store = stub_encrypted_object_store();
    const bucket = new Map<string, Buffer>();
    const { ctx } = make_ctx(store, bucket);
    const repository = new S3TeamsChannelShardRepository();
    const { storage_key: _omitted, ...root } = {
      storage_key: 'teams/data/aa/bb',
      checksum: 'c',
      size_bytes: 1,
      last_modified_at: '2025-01-01T00:00:00.000Z',
      hosted: {},
    };
    const malformed = shard({ threads: { 'root-1': { root, replies: {} } } as never });
    const malformed_key = plant_shard(ctx, store, bucket, malformed);

    const load = repository.load(ctx, malformed_key);

    await expect(load).rejects.toBeInstanceOf(UnreadableContentError);
    await expect(load).rejects.toThrow(malformed_key);
  });

  it('raises UnreadableContentError for a shard that is absent', async () => {
    const store = stub_encrypted_object_store();
    const { ctx } = make_ctx(store, new Map());
    const key = teams_channel_shard_key(TEAM, CHANNEL, 'absent');

    await expect(new S3TeamsChannelShardRepository().load(ctx, key)).rejects.toBeInstanceOf(
      UnreadableContentError,
    );
  });
});
