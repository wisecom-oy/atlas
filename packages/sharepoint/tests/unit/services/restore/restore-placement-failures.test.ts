/**
 * Files a SharePoint restore cannot place: an entry recording no library, a folder path that
 * cannot be created, an upload failing with something other than an Error, and a run cancelled
 * before it built its own result.
 */
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointSiteConnector,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { SharePointRestoreService } from '@/services/restore/restore.service';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() },
}));

const CONTENT = Buffer.from('restored-file-content');
const CHECKSUM = createHash('sha256').update(CONTENT).digest('hex');

function make_entry(file_id: string, fields: Partial<SharePointManifestEntry> = {}) {
  return {
    file_id,
    drive_id: 'drive-1',
    library_name: 'Documents',
    file_name: `${file_id}.docx`,
    parent_path: '/Reports',
    size_bytes: CONTENT.length,
    change_type: 'created',
    backup_at: '2026-08-17T00:00:00.000Z',
    storage_key: `sharepoint/data/site-1/${file_id}`,
    checksum: CHECKSUM,
    ...fields,
  } satisfies SharePointManifestEntry;
}

interface HarnessOptions {
  readonly entries: SharePointManifestEntry[];
  readonly connector?: Partial<Record<keyof SharePointSiteConnector, unknown>>;
  readonly open_tenant?: () => Promise<unknown>;
}

function make_harness({ entries, connector: overrides = {}, open_tenant }: HarnessOptions) {
  const store = in_memory_tenant_context('tenant-1');
  for (const { storage_key } of entries) {
    if (storage_key) store.set_raw(storage_key, store.ctx.encrypt(CONTENT, storage_key));
  }
  const factory = {
    create_readonly: vi.fn(open_tenant ?? (async () => store.ctx)),
  } as unknown as TenantContextFactory;
  const connector = {
    list_document_libraries: vi.fn().mockResolvedValue([]),
    create_folder: vi.fn().mockResolvedValue('folder-1'),
    upload_small_file: vi.fn().mockResolvedValue('item-1'),
    upload_large_file: vi.fn().mockResolvedValue('item-1'),
    ...overrides,
  } as unknown as SharePointSiteConnector;
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue({
      snapshot_id: 'sp-snap-1',
      site_id: 'site-1',
      created_at: new Date('2026-08-17T00:00:00.000Z'),
      total_files: entries.length,
      entries,
    }),
    list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('sharepoint'),
  } as unknown as SharePointManifestRepository;
  const service = new SharePointRestoreService(
    factory,
    connector,
    manifests,
    stub_owner_leases().leases,
  );
  return { service, connector };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SharePoint restore of files it cannot place', () => {
  it('skips an entry that records no library and names it, restoring the others', async () => {
    const { service, connector } = make_harness({
      entries: [make_entry('no-library', { drive_id: '' }), make_entry('placed')],
    });

    const result = await service.restore_sharepoint('tenant-1', 'site-1', {
      snapshot_id: 'sp-snap-1',
    });

    expect(result.files_restored).toBe(1);
    expect(result.files_skipped).toBe(1);
    expect(result.errors).toEqual(['no-library.docx: manifest entry records no library; skipped']);
    expect(connector.upload_small_file).toHaveBeenCalledTimes(1);
  });

  it('skips a file whose folder path cannot be created, without uploading it', async () => {
    const { service, connector } = make_harness({
      entries: [make_entry('file-1')],
      connector: { create_folder: vi.fn().mockRejectedValue(new Error('path too long')) },
    });

    const result = await service.restore_sharepoint('tenant-1', 'site-1', {
      snapshot_id: 'sp-snap-1',
      destination: 'Restore-1',
    });

    expect(result.files_restored).toBe(0);
    expect(result.files_skipped).toBe(1);
    expect(result.errors).toEqual([
      'Could not create folder path: /Restore-1/Reports in drive drive-1',
    ]);
    expect(connector.upload_small_file).not.toHaveBeenCalled();
  });

  it('records an upload that fails with a non-Error value by its string form', async () => {
    const { service } = make_harness({
      entries: [make_entry('file-1')],
      connector: { upload_small_file: vi.fn().mockRejectedValue('connection reset') },
    });

    const result = await service.restore_sharepoint('tenant-1', 'site-1', {
      snapshot_id: 'sp-snap-1',
    });

    expect(result.files_skipped).toBe(1);
    expect(result.errors).toEqual(['file-1.docx: connection reset']);
    expect(result.outcome_unknown).toEqual([]);
  });

  it('returns an empty interrupted result when cancelled before the restore could start', async () => {
    const controller = new AbortController();
    const reason = new Error('operator cancelled');
    const { service, connector } = make_harness({
      entries: [make_entry('file-1')],
      open_tenant: async () => {
        controller.abort(reason);
        throw reason;
      },
    });

    const result = await service.restore_sharepoint('tenant-1', 'site-1', {
      snapshot_id: 'sp-snap-1',
      abort_signal: controller.signal,
    });

    expect(result).toEqual({
      snapshot_id: 'sp-snap-1',
      files_restored: 0,
      folders_created: 0,
      files_skipped: 0,
      errors: [],
      outcome_unknown: [],
      interrupted: true,
    });
    expect(connector.upload_small_file).not.toHaveBeenCalled();
  });
});
