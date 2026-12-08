import { describe, it, expect, vi } from 'vitest';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import type {
  SharePointFileVersionIndexRepository,
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointSnapshotManifest,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { SharePointVerificationService } from '@/services/verification/verification.service';
import {
  latest_readable,
  readable_indexes,
  readable_manifests,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';

const TENANT_ID = 'tenant-1';
const SITE_ID = 'site-1';
const SNAPSHOT_ID = 'sp-snap-1';

function make_entry(file_id: string): SharePointManifestEntry {
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id}.pdf`,
    parent_path: '/Documents',
    size_bytes: 12,
    storage_key: `sharepoint/data/${SITE_ID}/${file_id}`,
    checksum: 'a'.repeat(64),
    backup_at: '2026-03-02T00:00:00.000Z',
    change_type: 'created',
  };
}

function service_with(entries: SharePointManifestEntry[], stored: string[]) {
  const storage = {
    exists: vi.fn(async (key: string) => stored.includes(key.split('/').pop() ?? '')),
    get: vi.fn(),
    get_stream: vi.fn(),
  };
  const ctx = { storage, destroy: vi.fn() } as unknown as TenantContext;
  const manifest: SharePointSnapshotManifest = {
    id: `${SITE_ID}-${SNAPSHOT_ID}`,
    tenant_id: TENANT_ID,
    site_id: SITE_ID,
    snapshot_id: SNAPSHOT_ID,
    created_at: new Date('2026-03-02T00:00:00Z'),
    total_files: entries.length,
    total_size_bytes: entries.length * 12,
    entries,
  };
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(manifest),
    find_latest_readable: vi.fn().mockResolvedValue(latest_readable()),
    list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([manifest])),
    ...drive_chain_reads('sharepoint'),
  } as unknown as SharePointManifestRepository;
  const indexes = {
    list_readable_by_site: vi.fn().mockResolvedValue(readable_indexes([])),
  } as unknown as SharePointFileVersionIndexRepository;
  const tenant_factory = {
    create_readonly: vi.fn().mockResolvedValue(ctx),
  } as unknown as TenantContextFactory;
  return {
    service: new SharePointVerificationService(tenant_factory, manifests, indexes),
    storage,
  };
}

describe('SharePointVerificationService fast mode (issue #1052)', () => {
  it('forwards fast to the shared flow: existence checks only, no content reads', async () => {
    const { service, storage } = service_with(
      [make_entry('present'), make_entry('absent')],
      ['present'],
    );

    const result = await service.verify_sharepoint_snapshot(TENANT_ID, SITE_ID, SNAPSHOT_ID, {
      fast: true,
    });

    expect(result.failed_file_ids).toEqual(['absent']);
    expect(storage.exists).toHaveBeenCalledTimes(2);
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.get_stream).not.toHaveBeenCalled();
  });
});
