import { describe, it, expect, vi } from 'vitest';
import type {
  OneDriveFileVersionIndexRepository,
  OneDriveManifestRepository,
  OneDriveSnapshotManifest,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { OneDriveVerificationService } from '@/services/verification/verification.service';
import type { DriveManifestEntry, DriveSnapshotManifest } from '@wisecom/atlas-drive/drive-ports';
import { verify_drive_snapshot } from '@wisecom/atlas-drive/verification/verify-snapshot';
import {
  latest_readable,
  readable_indexes,
  readable_manifests,
  readable_summaries,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';

const OWNER_ID = '00000000-0000-0000-0000-000000000001';

function make_entry(file_id: string, checksum: string | null = 'a'.repeat(64)) {
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id}.docx`,
    parent_path: '/Documents',
    size_bytes: 12,
    storage_key: `onedrive/data/${OWNER_ID}/${file_id}`,
    checksum: checksum ?? undefined,
    backup_at: '2026-03-02T00:00:00.000Z',
    change_type: 'created',
  } as DriveManifestEntry;
}

function fake_storage(stored: string[]) {
  return {
    exists: vi.fn(async (key: string) => stored.includes(key.split('/').pop() ?? '')),
    get: vi.fn(),
    get_stream: vi.fn(),
  };
}

function verify(
  entries: DriveManifestEntry[],
  storage: ReturnType<typeof fake_storage>,
  fast: boolean,
) {
  const ctx = { storage, destroy: vi.fn() } as unknown as TenantContext;
  const manifest = {
    snapshot_id: 'snap-1',
    created_at: new Date('2026-03-02T00:00:00Z'),
    entries,
  } as unknown as DriveSnapshotManifest;
  return verify_drive_snapshot(
    {
      workload: 'onedrive',
      tenant_factory: { create_readonly: async () => ctx } as unknown as TenantContextFactory,
      manifests: {
        workload: 'OneDrive',
        find_by_snapshot: async () => manifest,
        list_snapshot_summaries: async () => readable_summaries([]),
        read_manifest_at: async () => undefined,
      },
      list_indexes: async () => readable_indexes(),
    },
    'tenant-1',
    OWNER_ID,
    'snap-1',
    { fast },
  );
}

describe('drive verify fast mode (issue #1052)', () => {
  it('checks existence only and never reads content', async () => {
    const storage = fake_storage(['present']);

    const result = await verify([make_entry('present'), make_entry('absent')], storage, true);

    expect(result.failed_file_ids).toEqual(['absent']);
    expect(result.total_checked).toBe(2);
    expect(result.passed).toBe(1);
    expect(storage.exists).toHaveBeenCalledTimes(2);
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.get_stream).not.toHaveBeenCalled();
  });

  it('still fails an entry that records no checksum, without asking storage', async () => {
    const storage = fake_storage(['no-checksum']);

    const result = await verify([make_entry('no-checksum', null)], storage, true);

    expect(result.failed_file_ids).toEqual(['no-checksum']);
    expect(storage.exists).not.toHaveBeenCalled();
  });

  it('reads content when fast is off', async () => {
    const storage = fake_storage(['present']);
    storage.get_stream.mockRejectedValue(
      Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }),
    );

    const result = await verify([make_entry('present')], storage, false);

    expect(storage.get_stream).toHaveBeenCalledTimes(1);
    expect(storage.exists).not.toHaveBeenCalled();
    expect(result.failed_file_ids).toEqual(['present']);
  });

  it('names one blob storage refuses to answer for as unreadable (issue #1215)', async () => {
    const storage = fake_storage(['b']);
    storage.exists.mockRejectedValueOnce(
      Object.assign(new Error('AccessDenied'), { $metadata: { httpStatusCode: 403 } }),
    );

    const result = await verify([make_entry('a'), make_entry('b')], storage, true);

    expect(result).toMatchObject({ total_checked: 2, passed: 1, failed_file_ids: ['a'] });
    expect(result.failures).toEqual([{ id: 'a', reason: 'unreadable' }]);
  });

  it('propagates a storage failure when storage refuses everything', async () => {
    const storage = fake_storage([]);
    const denied = Object.assign(new Error('AccessDenied'), { $metadata: { httpStatusCode: 403 } });
    storage.exists.mockRejectedValue(denied);
    storage.get.mockRejectedValue(denied);

    await expect(verify([make_entry('a')], storage, true)).rejects.toBe(denied);
  });
});

describe('OneDriveVerificationService fast mode (issue #1052)', () => {
  it('forwards fast to the shared flow: existence checks only, no content reads', async () => {
    const storage = fake_storage(['present']);
    const ctx = { storage, destroy: vi.fn() } as unknown as TenantContext;
    const manifest = {
      id: `${OWNER_ID}-snap-1`,
      tenant_id: 'tenant-1',
      owner_id: OWNER_ID,
      snapshot_id: 'snap-1',
      created_at: new Date('2026-03-02T00:00:00Z'),
      total_files: 2,
      total_size_bytes: 24,
      entries: [make_entry('present'), make_entry('absent')],
    } as OneDriveSnapshotManifest;
    const manifests = {
      find_by_snapshot: vi.fn().mockResolvedValue(manifest),
      find_latest_readable: vi.fn().mockResolvedValue(latest_readable()),
      list_readable_snapshots_by_owner: vi.fn().mockResolvedValue(readable_manifests([manifest])),
      ...drive_chain_reads('onedrive'),
    } as unknown as OneDriveManifestRepository;
    const indexes = {
      list_readable_by_owner: vi.fn().mockResolvedValue(readable_indexes([])),
    } as unknown as OneDriveFileVersionIndexRepository;
    const service = new OneDriveVerificationService(
      { create_readonly: vi.fn().mockResolvedValue(ctx) } as unknown as TenantContextFactory,
      manifests,
      indexes,
    );

    const result = await service.verify_onedrive_snapshot('tenant-1', OWNER_ID, 'snap-1', {
      fast: true,
    });

    expect(result.failed_file_ids).toEqual(['absent']);
    expect(storage.exists).toHaveBeenCalledTimes(2);
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.get_stream).not.toHaveBeenCalled();
  });
});
