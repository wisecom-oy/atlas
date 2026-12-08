import { describe, it, expect, vi } from 'vitest';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import type { Manifest, TenantContext } from '@wisecom/atlas-types';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { stub_tenant_create_decipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-decipher';

/**
 * Issue #340: a manifest is encrypted with the tenant key and nothing in the ciphertext says which
 * manifest it is, so any manifest in the tenant authenticates at any other manifest's key. The
 * pointer lookups already compared the id they had; the legacy scan and the listings did not.
 */

function make_manifest(owner_id: string, snapshot_id: string): Manifest {
  return {
    id: `${owner_id}-${snapshot_id}`,
    tenant_id: 'test-tenant',
    owner_id,
    snapshot_id,
    created_at: new Date('2026-01-15T10:00:00Z'),
    total_objects: 0,
    total_size_bytes: 0,
    delta_links: {},
    entries: [],
  };
}

function make_ctx(objects: Record<string, Manifest>): TenantContext {
  return {
    tenant_id: 'test-tenant',
    storage: {
      put: vi.fn(),
      get: vi.fn(async (key: string) => {
        const value = objects[key];
        if (!value) throw new Error(`missing ${key}`);
        return Buffer.concat([Buffer.from('ENC:'), Buffer.from(JSON.stringify(value))]);
      }),
      list: vi.fn(async (prefix: string) =>
        Object.keys(objects).filter((key) => key.startsWith(prefix)),
      ),
      list_stale: vi.fn(async () => []),
      delete: vi.fn(),
      delete_version: vi.fn(),
      exists: vi.fn(),
      list_versions: vi.fn().mockResolvedValue([]),
      begin_multipart_upload: vi.fn(),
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

describe('Outlook manifest identity (issue #340)', () => {
  const repo = new S3OutlookManifestRepository();

  it('returns the manifest when the body is the identity its key names', async () => {
    const ctx = make_ctx({
      'manifests/user@test.com/snap-1.json': make_manifest('user@test.com', 'snap-1'),
    });

    const found = await repo.find_by_snapshot(ctx, 'snap-1');

    expect(found?.snapshot_id).toBe('snap-1');
  });

  it('refuses a manifest whose body names another owner and snapshot', async () => {
    // Valid ciphertext for this tenant, planted at another snapshot's key. No pointer object
    // exists, so this is the legacy scan path that had no identity check at all.
    const ctx = make_ctx({
      'manifests/user@test.com/snap-1.json': make_manifest('other@test.com', 'snap-2'),
    });

    await expect(repo.find_by_snapshot(ctx, 'snap-1')).rejects.toThrow(
      /decrypts to other@test.com\/snap-2/,
    );
  });

  it('refuses the planted manifest through the listing path as well', async () => {
    const ctx = make_ctx({
      'manifests/user@test.com/snap-1.json': make_manifest('other@test.com', 'snap-2'),
    });

    await expect(repo.list_all_manifests(ctx)).rejects.toThrow(
      /refusing to use a manifest that is not the one the key names/,
    );
  });
});

/** Issue #341: absence and a manifest nobody could read used to be the same `undefined`. */
describe('Outlook manifest absence versus damage (issue #341)', () => {
  const repo = new S3OutlookManifestRepository();

  it('returns undefined when the object genuinely is not there', async () => {
    const ctx = make_ctx({});
    const absent = Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    vi.mocked(ctx.storage.list).mockResolvedValue(['manifests/user@test.com/snap-1.json']);
    vi.mocked(ctx.storage.get).mockRejectedValue(absent);

    await expect(repo.find_by_snapshot(ctx, 'snap-1')).resolves.toBeUndefined();
  });

  it('raises when the object is there but cannot be decrypted', async () => {
    const ctx = make_ctx({});
    vi.mocked(ctx.storage.list).mockResolvedValue(['manifests/user@test.com/snap-1.json']);
    vi.mocked(ctx.storage.get).mockResolvedValue(Buffer.from('ENC:'));
    vi.mocked(ctx.decrypt).mockImplementation(() => {
      throw new Error('Unsupported state or unable to authenticate data');
    });

    await expect(repo.find_by_snapshot(ctx, 'snap-1')).rejects.toThrow(
      /The Outlook manifest does not decrypt or parse: manifests\/user@test.com\/snap-1.json/,
    );
  });
});
