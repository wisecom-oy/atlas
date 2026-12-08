import { describe, it, expect, vi } from 'vitest';
import type { TenantContext, TenantContextFactory } from '@wisecom/atlas-types';
import type { DriveManifestEntry, DriveSnapshotManifest } from '@wisecom/atlas-drive/drive-ports';
import { verify_drive_snapshot } from '@wisecom/atlas-drive/verification/verify-snapshot';
import {
  readable_indexes,
  readable_summaries,
} from '@wisecom/atlas-types/testing/readable-listing';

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
      workload: 'sharepoint',
      tenant_factory: { create_readonly: async () => ctx } as unknown as TenantContextFactory,
      manifests: {
        workload: 'SharePoint',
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
});
