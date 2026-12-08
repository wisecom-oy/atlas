import { describe, it, expect, vi, beforeEach } from 'vitest';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { InvalidManifestDateError } from '@/adapters/manifest.errors';
import type { TenantContext } from '@wisecom/atlas-types';
import type { Manifest } from '@wisecom/atlas-types';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { stub_tenant_create_decipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-decipher';

function make_mock_context(): TenantContext {
  return {
    tenant_id: 'test-tenant',
    storage: {
      put: vi.fn(),
      get: vi.fn(),
      delete: vi.fn(),
      delete_version: vi.fn(),
      exists: vi.fn(),
      list: vi.fn(),
      list_stale: vi.fn(async () => []),
      list_versions: vi.fn().mockResolvedValue([]),
      begin_multipart_upload: vi.fn().mockResolvedValue({
        upload_part: vi.fn(),
        complete: vi.fn(),
        abort: vi.fn(),
      }),
      copy: vi.fn(),
      get_with_etag: vi.fn(),
      get_stream: vi.fn(),
      validate_object_lock_policy: vi.fn(),
      abort_incomplete_uploads: vi.fn().mockResolvedValue(0),
      probe_immutability: vi.fn(),
    },
    encrypt: vi.fn((data: Buffer) => Buffer.concat([Buffer.from('ENC:'), data])),
    decrypt: vi.fn((data: Buffer) => data.subarray(4)),
    create_cipher: stub_tenant_create_cipher,
    create_content_hmac: stub_tenant_create_content_hmac,
    create_decipher: stub_tenant_create_decipher,
    destroy: vi.fn(),
  };
}

function make_manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    id: 'manifest-1',
    tenant_id: 'test-tenant',
    owner_id: 'user@test.com',
    snapshot_id: 'snap-1',
    created_at: new Date('2026-01-15T10:00:00Z'),
    total_objects: 2,
    total_size_bytes: 1024,
    delta_links: { folder1: 'https://delta/link' },
    entries: [
      {
        object_id: 'msg-1',
        storage_key: 'data/user@test.com/abc',
        checksum: 'abc',
        size_bytes: 512,
      },
      {
        object_id: 'msg-2',
        storage_key: 'data/user@test.com/def',
        checksum: 'def',
        size_bytes: 512,
      },
    ],
    ...overrides,
  };
}

function encrypted_json(value: unknown): Buffer {
  return Buffer.concat([Buffer.from('ENC:'), Buffer.from(JSON.stringify(value))]);
}

describe('S3OutlookManifestRepository', () => {
  let repo: S3OutlookManifestRepository;
  let ctx: TenantContext;

  beforeEach(() => {
    repo = new S3OutlookManifestRepository();
    ctx = make_mock_context();
  });

  // `save` is covered in s3-outlook-manifest-repository-save.test.ts, over the shared in-memory context.

  describe('find_by_snapshot', () => {
    it('loads an indexed snapshot without listing owner prefixes', async () => {
      const manifest = make_manifest();
      const pointer = encrypted_json({
        manifest_key: 'manifests/user@test.com/snap-1.json',
      });
      vi.mocked(ctx.storage.get)
        .mockResolvedValueOnce(pointer)
        .mockResolvedValueOnce(encrypted_json(manifest));

      const result = await repo.find_by_snapshot(ctx, 'snap-1');

      expect(result?.snapshot_id).toBe('snap-1');
      expect(ctx.storage.list).not.toHaveBeenCalled();
      expect(ctx.storage.get).toHaveBeenCalledTimes(2);
    });

    it('falls back to the legacy manifest layout', async () => {
      const manifest = make_manifest();
      const encrypted = encrypted_json(manifest);

      vi.mocked(ctx.storage.get)
        .mockRejectedValueOnce(new Error('snapshot pointer not found'))
        .mockResolvedValueOnce(encrypted);
      vi.mocked(ctx.storage.list).mockResolvedValue(['manifests/user@test.com/snap-1.json']);

      const result = await repo.find_by_snapshot(ctx, 'snap-1');
      expect(result).toBeDefined();
      expect(result!.snapshot_id).toBe('snap-1');
    });

    it('returns undefined when no match', async () => {
      vi.mocked(ctx.storage.get).mockRejectedValueOnce(new Error('snapshot pointer not found'));
      vi.mocked(ctx.storage.list).mockResolvedValue([]);

      const result = await repo.find_by_snapshot(ctx, 'nonexistent');
      expect(result).toBeUndefined();
    });
  });

  describe('find_latest_readable', () => {
    it('loads the indexed latest manifest without scanning snapshot history', async () => {
      const manifest = make_manifest({
        snapshot_id: 'snap-new',
        created_at: new Date('2026-06-01T00:00:00Z'),
      });
      const pointer = encrypted_json({
        manifest_key: 'manifests/user@test.com/snap-new.json',
      });
      const encrypted = encrypted_json(manifest);

      vi.mocked(ctx.storage.get).mockResolvedValueOnce(pointer).mockResolvedValueOnce(encrypted);

      const result = (await repo.find_latest_readable(ctx, 'user@test.com')).manifest;

      expect(result?.snapshot_id).toBe('snap-new');
      expect(ctx.storage.list).not.toHaveBeenCalled();
      expect(ctx.storage.get).toHaveBeenCalledTimes(2);
    });

    it('returns the most recent manifest', async () => {
      const older = make_manifest({
        id: 'old',
        snapshot_id: 'snap-old',
        created_at: new Date('2025-01-01T00:00:00Z'),
      });
      const newer = make_manifest({
        id: 'new',
        snapshot_id: 'snap-new',
        created_at: new Date('2026-06-01T00:00:00Z'),
      });

      const enc_old = encrypted_json(older);
      const enc_new = encrypted_json(newer);

      vi.mocked(ctx.storage.get)
        .mockRejectedValueOnce(absent('latest pointer not found'))
        .mockResolvedValueOnce(enc_old)
        .mockResolvedValueOnce(enc_new);
      vi.mocked(ctx.storage.list).mockResolvedValue([
        'manifests/user@test.com/snap-old.json',
        'manifests/user@test.com/snap-new.json',
      ]);

      const result = (await repo.find_latest_readable(ctx, 'user@test.com')).manifest;
      expect(result).toBeDefined();
      expect(result!.id).toBe('new');
    });

    it('returns undefined for empty mailbox', async () => {
      vi.mocked(ctx.storage.get).mockRejectedValueOnce(absent('latest pointer not found'));
      vi.mocked(ctx.storage.list).mockResolvedValue([]);

      const result = await repo.find_latest_readable(ctx, 'user@test.com');
      expect(result).toEqual({ manifest: undefined, unreadable_keys: [] });
    });
  });

  describe('list_all_manifests', () => {
    it('bounds parallel manifest downloads', async () => {
      const keys = Array.from(
        { length: 12 },
        (_, index) => `manifests/user@test.com/snap-${index}.json`,
      );
      let in_flight = 0;
      let max_in_flight = 0;
      let started = 0;
      let signal_first_batch!: () => void;
      let signal_all_started!: () => void;
      const first_batch_started = new Promise<void>((resolve) => {
        signal_first_batch = resolve;
      });
      const all_downloads_started = new Promise<void>((resolve) => {
        signal_all_started = resolve;
      });
      const pending_releases: (() => void)[] = [];
      vi.mocked(ctx.storage.list).mockResolvedValue(keys);
      vi.mocked(ctx.storage.get).mockImplementation(
        (key) =>
          new Promise<Buffer>((resolve) => {
            in_flight++;
            started++;
            max_in_flight = Math.max(max_in_flight, in_flight);
            if (in_flight === 8) signal_first_batch();
            if (started === keys.length) signal_all_started();
            pending_releases.push(() => {
              in_flight--;
              const snapshot_id = key.split('/').at(-1)!.replace('.json', '');
              resolve(encrypted_json(make_manifest({ snapshot_id })));
            });
          }),
      );

      const manifests_promise = repo.list_all_manifests(ctx);
      await first_batch_started;

      expect(ctx.storage.get).toHaveBeenCalledTimes(8);
      expect(max_in_flight).toBe(8);
      for (const release of pending_releases.splice(0)) release();

      await all_downloads_started;
      for (const release of pending_releases.splice(0)) release();
      const manifests = await manifests_promise;

      expect(manifests).toHaveLength(keys.length);
      expect(max_in_flight).toBe(8);
    });
  });

  describe('list_by_owner', () => {
    it("reads only the requested mailbox's manifests, never another mailbox's", async () => {
      const stored = new Map(
        [
          make_manifest({ owner_id: 'alice@test.com', snapshot_id: 'a1' }),
          make_manifest({ owner_id: 'alice@test.com', snapshot_id: 'a2' }),
          make_manifest({ owner_id: 'alice@test.com.au', snapshot_id: 'x1' }),
          make_manifest({ owner_id: 'bob@test.com', snapshot_id: 'b1' }),
        ].map((m) => [`manifests/${m.owner_id}/${m.snapshot_id}.json`, m]),
      );
      vi.mocked(ctx.storage.list).mockImplementation(async (prefix) =>
        [...stored.keys()].filter((key) => key.startsWith(prefix)),
      );
      vi.mocked(ctx.storage.get).mockImplementation(async (key) => encrypted_json(stored.get(key)));

      const manifests = await repo.list_by_owner(ctx, 'alice@test.com');

      expect(manifests.map((m) => m.snapshot_id).sort()).toEqual(['a1', 'a2']);
      expect(ctx.storage.list).toHaveBeenCalledWith('manifests/alice@test.com/');
      const fetched = vi.mocked(ctx.storage.get).mock.calls.map(([key]) => key);
      expect(fetched.every((key) => key.startsWith('manifests/alice@test.com/'))).toBe(true);
    });
  });

  describe('created_at', () => {
    it('returns Date created_at from list_by_owner', async () => {
      const stored = new Map([['manifests/user@test.com/snap-1.json', make_manifest()]]);
      vi.mocked(ctx.storage.list).mockResolvedValue([...stored.keys()]);
      vi.mocked(ctx.storage.get).mockImplementation(async (key) => encrypted_json(stored.get(key)));

      const [found] = await repo.list_by_owner(ctx, 'user@test.com');

      expect(found?.created_at).toBeInstanceOf(Date);
    });

    it('rejects a manifest whose created_at is not a parseable date', async () => {
      const bad = { ...make_manifest(), created_at: 'not-a-date' };
      vi.mocked(ctx.storage.list).mockResolvedValue(['manifests/user@test.com/snap-1.json']);
      vi.mocked(ctx.storage.get).mockResolvedValue(encrypted_json(bad));

      await expect(repo.list_by_owner(ctx, 'user@test.com')).rejects.toBeInstanceOf(
        InvalidManifestDateError,
      );
    });
  });
});

/** A storage error shaped the way S3 reports a missing key. */
function absent(message: string): Error {
  return Object.assign(new Error(message), { name: 'NoSuchKey' });
}
