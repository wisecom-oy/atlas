import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { createHash } from 'node:crypto';
import { apply_overrides, type Overrides } from '@wisecom/atlas-types/testing/apply-overrides';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  SharePointManifestEntry,
  SharePointSnapshotManifest,
  SharePointFileVersionIndex,
  SharePointManifestRepository,
  SharePointFileVersionIndexRepository,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { stub_encrypted_object_store } from '@wisecom/atlas-types/testing/tenant-context/stub-encrypted-object-store';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { SharePointVerificationService } from '@/services/verification/verification.service';
import {
  latest_readable,
  readable_indexes,
  readable_manifests,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';

const TENANT_ID = 'tenant-1';
const SITE_ID = 'site-1';
const SNAPSHOT_ID = 'snap-1';

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function make_entry(overrides: Overrides<SharePointManifestEntry> = {}): SharePointManifestEntry {
  const content = Buffer.from('file-content');
  return apply_overrides<SharePointManifestEntry>(
    {
      file_id: 'file-1',
      drive_id: 'drive-1',
      file_name: 'doc.pdf',
      parent_path: '/Documents',
      size_bytes: content.length,
      storage_key: `sharepoint/data/${SITE_ID}/${sha256(content)}`,
      checksum: sha256(content),
      backup_at: new Date().toISOString(),
      change_type: 'created',
    },
    overrides,
  );
}

function make_manifest(entries: SharePointManifestEntry[]): SharePointSnapshotManifest {
  return {
    id: `${SITE_ID}-${SNAPSHOT_ID}`,
    tenant_id: TENANT_ID,
    site_id: SITE_ID,
    snapshot_id: SNAPSHOT_ID,
    created_at: new Date(),
    total_files: entries.length,
    total_size_bytes: entries.reduce((sum, e) => sum + e.size_bytes, 0),
    entries,
  };
}

function make_index(file_id: string, has_snapshot: boolean): SharePointFileVersionIndex {
  return {
    file_id,
    site_id: SITE_ID,
    versions: has_snapshot
      ? [
          {
            snapshot_id: SNAPSHOT_ID,
            backup_at: new Date().toISOString(),
            drive_id: 'drive-1',
            file_name: 'doc.pdf',
            parent_path: '/Documents',
            size_bytes: 12,
            change_type: 'created',
          },
        ]
      : [],
  };
}

function create_mocks() {
  const plaintext = Buffer.from('file-content');
  const store = stub_encrypted_object_store();
  const stored = store.encrypt(plaintext);

  const ctx: TenantContext = {
    storage: {
      exists: vi.fn().mockResolvedValue(true),
      get_stream: vi.fn().mockImplementation(async () => store.stream(stored)),
      put: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
      get_with_etag: vi.fn(),
    },
    encrypt: vi.fn().mockReturnValue(stored),
    create_decipher: vi.fn().mockImplementation(store.create_decipher),
    create_cipher: vi.fn(),
    create_content_hmac: stub_tenant_create_content_hmac,
    destroy: vi.fn(),
  } as unknown as TenantContext;

  const tenant_factory: TenantContextFactory = {
    create: vi.fn().mockResolvedValue(ctx),
    create_readonly: vi.fn().mockResolvedValue(ctx),
    create_storage_only: vi.fn().mockResolvedValue(ctx),
  };

  const manifests: SharePointManifestRepository = {
    save: vi.fn(),
    find_by_snapshot: vi.fn(),
    find_latest_readable: vi.fn().mockResolvedValue(latest_readable()),
    list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('sharepoint'),
  } as unknown as SharePointManifestRepository;

  const indexes: SharePointFileVersionIndexRepository = {
    list_readable_by_site: vi.fn().mockResolvedValue(readable_indexes([])),
  } as unknown as SharePointFileVersionIndexRepository;

  return { ctx, tenant_factory, manifests, indexes, store };
}

describe('SharePointVerificationService', () => {
  let service: SharePointVerificationService;
  let mocks: ReturnType<typeof create_mocks>;

  beforeEach(() => {
    mocks = create_mocks();
    service = new SharePointVerificationService(
      mocks.tenant_factory as unknown as TenantContextFactory,
      mocks.manifests,
      mocks.indexes,
    );
  });

  /** Replaces the bytes storage streams back for every object read. */
  const serve_object = (stored: Buffer): void => {
    vi.mocked(mocks.ctx.storage.get_stream as ReturnType<typeof vi.fn>).mockImplementation(
      async () => mocks.store.stream(stored),
    );
  };

  it('throws when no manifest is found', async () => {
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(undefined);

    await expect(
      service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID),
    ).rejects.toThrow(/No SharePoint manifest found/);
  });

  it('returns all passed when blobs are intact and indexes are consistent', async () => {
    const entry = make_entry();
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, true)]),
    );

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.total_checked).toBe(1);
    expect(result.passed).toBe(1);
    expect(result.failed_file_ids).toHaveLength(0);
    expect(result.index_issues).toHaveLength(0);
  });

  it('reports blob mismatch when the stored content has a different checksum', async () => {
    const entry = make_entry();
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, true)]),
    );
    serve_object(mocks.store.encrypt(Buffer.from('tampered-content')));

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.failed_file_ids).toContain(entry.file_id);
    expect(result.passed).toBe(0);
  });

  it('reports a blob absent from storage as corrupt', async () => {
    const entry = make_entry();
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, true)]),
    );
    vi.mocked(mocks.ctx.storage.get_stream as ReturnType<typeof vi.fn>).mockRejectedValue(
      Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }),
    );

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.failed_file_ids).toContain(entry.file_id);
  });

  it('reports index issue when file version index is missing', async () => {
    const entry = make_entry();
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.index_issues).toHaveLength(1);
    expect(result.index_issues[0]).toContain('missing index version');
  });

  it('reports index issue when index has no record for this snapshot', async () => {
    const entry = make_entry();
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, false)]),
    );

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.index_issues).toHaveLength(1);
  });

  it('skips blob check for deleted entries', async () => {
    const entry = make_entry({
      change_type: 'deleted',
      storage_key: undefined,
      checksum: undefined,
    });
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, true)]),
    );

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.total_checked).toBe(0);
    expect(result.passed).toBe(0);
    expect(result.failed_file_ids).toHaveLength(0);
  });

  it('skips blob check for entries without storage key', async () => {
    const entry = make_entry({ storage_key: undefined, checksum: undefined });
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, true)]),
    );

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.total_checked).toBe(0);
    expect(result.failed_file_ids).toHaveLength(0);
  });

  it('reports blob corrupt when the stored ciphertext fails its auth tag', async () => {
    const entry = make_entry();
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(make_manifest([entry]));
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index(entry.file_id, true)]),
    );
    const corrupted = mocks.store.encrypt(Buffer.from('file-content'));
    corrupted[corrupted.length - 1] ^= 0xff;
    serve_object(corrupted);

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.failed_file_ids).toContain(entry.file_id);
  });

  it('handles multiple entries with mixed outcomes', async () => {
    const good_content = Buffer.from('good-data');
    const good_entry = make_entry({
      file_id: 'file-good',
      checksum: sha256(good_content),
    });
    const bad_entry = make_entry({ file_id: 'file-bad' });
    const deleted_entry = make_entry({
      file_id: 'file-del',
      change_type: 'deleted',
      storage_key: undefined,
      checksum: undefined,
    });

    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(
      make_manifest([good_entry, bad_entry, deleted_entry]),
    );

    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index('file-del', true), make_index('file-good', true)]),
    );

    serve_object(mocks.store.encrypt(good_content));

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID);

    expect(result.total_checked).toBe(2);
    expect(result.index_issues.length).toBeGreaterThanOrEqual(1);
  });
  it('does not start another object read after interruption', async () => {
    let interrupted = false;
    vi.mocked(mocks.manifests.find_by_snapshot).mockResolvedValue(
      make_manifest([make_entry({ file_id: 'f1' }), make_entry({ file_id: 'f2' })]),
    );
    vi.mocked(mocks.indexes.list_readable_by_site).mockResolvedValue(
      readable_indexes([make_index('f1', true), make_index('f2', true)]),
    );
    const on_progress = vi.fn((event: { phase: string; processed: number }) => {
      if (event.phase === 'processing' && event.processed === 1) interrupted = true;
    });

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID, {
      on_progress,
      should_interrupt: () => interrupted,
    });

    expect(result).toMatchObject({ total_checked: 1, passed: 1, interrupted: true });
    expect(mocks.ctx.storage.get_stream).toHaveBeenCalledTimes(1);
    expect(on_progress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'interrupted' }));
  });
});
