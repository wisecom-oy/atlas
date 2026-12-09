import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import type {
  DrivePermission,
  OneDriveConnector,
  OneDriveManifestEntry,
  OneDriveManifestRepository,
  OneDriveRestoreOptions,
  OneDriveSnapshotManifest,
  OperationProgressEvent,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { OneDriveRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1088: the order of one OneDrive restore. The first progress event comes before the drive
 * routing that can refuse the run, folder metadata waits until every file is handled, and a stop
 * during the folder pass reports the restore as interrupted.
 */
const CONTENT = Buffer.from('file-content');
const CHECKSUM = createHash('sha256').update(CONTENT).digest('hex');
const GRANT: DrivePermission = { roles: ['write'], granted_to: { type: 'user', id: 'user-id' } };

function file(file_id: string, drive_id = 'drive-1'): OneDriveManifestEntry {
  return {
    file_id,
    drive_id,
    file_name: `${file_id}.docx`,
    parent_path: '/Projects',
    size_bytes: CONTENT.length,
    change_type: 'created',
    backup_at: '2026-11-01T00:00:00.000Z',
    storage_key: `onedrive/data/${file_id}`,
    checksum: CHECKSUM,
  };
}

const SHARED_FOLDER: OneDriveManifestEntry = {
  file_id: 'folder-1',
  drive_id: 'drive-1',
  file_name: 'Projects',
  parent_path: '/',
  size_bytes: 0,
  change_type: 'created',
  backup_at: '2026-11-01T00:00:00.000Z',
  kind: 'folder',
  permissions: [GRANT],
};

function make_service(entries: OneDriveManifestEntry[]) {
  const manifest = {
    id: 'm-1',
    tenant_id: 'tenant-1',
    snapshot_id: 'snap-1',
    owner_id: 'owner-1',
    created_at: new Date('2026-11-01T00:00:00.000Z'),
    total_files: entries.length,
    total_size_bytes: entries.length * CONTENT.length,
    entries,
  } as OneDriveSnapshotManifest;
  const ctx = {
    tenant_id: 'tenant-1',
    storage: { get: vi.fn().mockResolvedValue(CONTENT) },
    decrypt: vi.fn((data: Buffer) => data),
    destroy: vi.fn(),
  } as unknown as TenantContext;
  const factory = {
    create: vi.fn().mockResolvedValue(ctx),
    create_readonly: vi.fn().mockResolvedValue(ctx),
  } as unknown as TenantContextFactory;
  let folder_seq = 0;
  const connector = {
    list_drives: vi.fn().mockResolvedValue([{ drive_id: 'drive-1', drive_name: 'Documents' }]),
    create_folder: vi.fn(async () => `folder-${++folder_seq}`),
    upload_small_file: vi.fn().mockResolvedValue('uploaded-item'),
    upload_large_file: vi.fn().mockResolvedValue('uploaded-item'),
    grant_item_access: vi.fn().mockResolvedValue({ status: 'applied' }),
    create_item_link: vi.fn().mockResolvedValue({ status: 'applied' }),
  };
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(manifest),
    list_readable_snapshots_by_owner: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('onedrive'),
  } as unknown as OneDriveManifestRepository;
  const service = new OneDriveRestoreService(
    factory,
    connector as unknown as OneDriveConnector,
    manifests,
    stub_owner_leases().leases,
  );
  const restore = (options: Omit<OneDriveRestoreOptions, 'snapshot_id'> = {}) =>
    service.restore_onedrive('tenant-1', 'owner-1', { snapshot_id: 'snap-1', ...options });
  return { restore, connector };
}

/** True once a progress event reports the given number of files handled. */
function handled(event: OperationProgressEvent, count: number): boolean {
  return event.phase === 'processing' && event.processed === count;
}

describe('OneDrive restore run orchestration (issue #1088)', () => {
  it('reports the run as processing before a cross-owner drive mapping refuses it', async () => {
    const { restore } = make_service([file('file-1', 'drive-a'), file('file-2', 'drive-b')]);
    const events: OperationProgressEvent[] = [];

    await expect(
      restore({ target_owner_id: 'owner-2', on_progress: (event) => events.push(event) }),
    ).rejects.toThrow(/spans 2 drives/);

    expect(events).toContainEqual(
      expect.objectContaining({ phase: 'processing', processed: 0, total: 2 }),
    );
  });

  it('applies no folder metadata while files are left over', async () => {
    const { restore, connector } = make_service([file('file-1'), file('file-2'), SHARED_FOLDER]);
    // A stop seen once, after the first file: the folder pass would not see it again, so only
    // the files-left-over guard keeps the folder's grant from landing before the second file.
    let stop_pending = false;

    const result = await restore({
      restore_permissions: true,
      on_progress: (event) => {
        if (handled(event, 1)) stop_pending = true;
      },
      should_interrupt: () => {
        const stop = stop_pending;
        stop_pending = false;
        return stop;
      },
    });

    expect(result.files_restored).toBe(1);
    expect(result.interrupted).toBe(true);
    expect(connector.grant_item_access).not.toHaveBeenCalled();
  });

  it('reports a restore stopped during the folder pass as interrupted', async () => {
    const { restore, connector } = make_service([file('file-1'), SHARED_FOLDER]);
    const controller = new AbortController();

    const result = await restore({
      restore_permissions: true,
      abort_signal: controller.signal,
      // Ctrl+C right after the last file: the file pass is done, the folder pass is not.
      on_progress: (event) => {
        if (handled(event, 1)) controller.abort(new Error('Run interrupted by Ctrl+C'));
      },
    });

    expect(result.files_restored).toBe(1);
    expect(connector.grant_item_access).not.toHaveBeenCalled();
    expect(result.interrupted).toBe(true);
  });
});
