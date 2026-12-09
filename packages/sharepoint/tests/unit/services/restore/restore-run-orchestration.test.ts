import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import type {
  DrivePermission,
  OperationProgressEvent,
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointRestoreOptions,
  SharePointSiteConnector,
} from '@wisecom/atlas-types';
import { SharePointRestoreService } from '@/services/restore/restore.service';

/** Issue #1088: a SharePoint restore applies folder metadata only once every file is handled. */
const CONTENT = Buffer.from('restored-file-content');
const CHECKSUM = createHash('sha256').update(CONTENT).digest('hex');
const GRANT: DrivePermission = { roles: ['read'], granted_to: { type: 'user', id: 'user-id' } };

function file(file_id: string): SharePointManifestEntry {
  return {
    file_id,
    drive_id: 'drive-1',
    library_name: 'Documents',
    file_name: `${file_id}.docx`,
    parent_path: '/Reports',
    size_bytes: CONTENT.length,
    change_type: 'created',
    backup_at: '2026-11-01T00:00:00.000Z',
    storage_key: `sharepoint/data/site-1/${file_id}`,
    checksum: CHECKSUM,
  };
}

const SHARED_FOLDER: SharePointManifestEntry = {
  file_id: 'folder-1',
  drive_id: 'drive-1',
  library_name: 'Documents',
  file_name: 'Reports',
  parent_path: '/',
  size_bytes: 0,
  change_type: 'created',
  backup_at: '2026-11-01T00:00:00.000Z',
  kind: 'folder',
  permissions: [GRANT],
};

function make_service(entries: SharePointManifestEntry[]) {
  const store = in_memory_tenant_context('tenant-1');
  for (const { storage_key } of entries) {
    if (storage_key) store.set_raw(storage_key, store.ctx.encrypt(CONTENT, storage_key));
  }
  let folder_seq = 0;
  const connector = {
    list_document_libraries: vi.fn().mockResolvedValue([]),
    create_folder: vi.fn(async () => `folder-${++folder_seq}`),
    upload_small_file: vi.fn().mockResolvedValue('uploaded-item'),
    upload_large_file: vi.fn().mockResolvedValue('uploaded-item'),
    grant_item_access: vi.fn().mockResolvedValue({ status: 'applied' }),
    create_item_link: vi.fn().mockResolvedValue({ status: 'applied' }),
  };
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue({
      snapshot_id: 'sp-snap-1',
      site_id: 'site-1',
      created_at: new Date('2026-11-01T00:00:00.000Z'),
      total_files: entries.length,
      entries,
    }),
    list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('sharepoint'),
  } as unknown as SharePointManifestRepository;
  const service = new SharePointRestoreService(
    tenant_factory_for(store.ctx),
    connector as unknown as SharePointSiteConnector,
    manifests,
    stub_owner_leases().leases,
  );
  const restore = (options: Omit<SharePointRestoreOptions, 'snapshot_id'> = {}) =>
    service.restore_sharepoint('tenant-1', 'site-1', { snapshot_id: 'sp-snap-1', ...options });
  return { restore, connector };
}

describe('SharePoint restore run orchestration (issue #1088)', () => {
  it('applies no folder metadata while files are left over', async () => {
    const { restore, connector } = make_service([file('file-1'), file('file-2'), SHARED_FOLDER]);
    // A stop seen once, after the first file: the folder pass would not see it again, so only
    // the files-left-over guard keeps the folder's grant from landing before the second file.
    // `OperationControlOptions.should_interrupt` need not latch, and an SDK caller may pass one
    // that does not, so this guard is what protects that case.
    let stop_pending = false;

    const result = await restore({
      restore_permissions: true,
      on_progress: (event: OperationProgressEvent) => {
        if (event.phase === 'processing' && event.processed === 1) stop_pending = true;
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

  it('applies the folder metadata once every file is handled', async () => {
    const { restore, connector } = make_service([file('file-1'), file('file-2'), SHARED_FOLDER]);

    const result = await restore({ restore_permissions: true });

    expect(result.files_restored).toBe(2);
    expect(result.interrupted).toBe(false);
    expect(connector.grant_item_access).toHaveBeenCalledTimes(1);
  });
});
