import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apply_overrides, type Overrides } from '@wisecom/atlas-types/testing/apply-overrides';
import { Container } from 'inversify';
import 'reflect-metadata';
import { SharePointSaveService } from '@/services/save/save.service';
import {
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import type {
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointSnapshotManifest,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import type * as FileSaveZipWriterModule from '@wisecom/atlas-core/services/shared/save-archive/file-save-zip-writer';
vi.mock(
  '@wisecom/atlas-core/services/shared/save-archive/file-save-zip-writer',
  async (import_original) => {
    const actual = await import_original<typeof FileSaveZipWriterModule>();
    const mock_archive = {
      append: vi.fn(),
      finalize: vi.fn().mockResolvedValue(undefined),
      pointer: vi.fn().mockReturnValue(8192),
    };
    return {
      ...actual,
      create_file_archive: vi.fn().mockReturnValue({
        archive: mock_archive,
        promise: Promise.resolve(8192),
        publish: vi.fn().mockResolvedValue(undefined),
        abort: vi.fn().mockResolvedValue(undefined),
      }),
      add_file_to_archive: vi.fn().mockResolvedValue(undefined),
      finalize_file_archive: vi.fn().mockResolvedValue(undefined),
    };
  },
);

vi.mock('@wisecom/atlas-drive/restore/streaming-restore', () => ({
  should_stream_restore: vi.fn().mockReturnValue(false),
  verify_streaming_checksum: vi.fn().mockReturnValue(true),
}));

function make_entry(overrides: Overrides<SharePointManifestEntry> = {}): SharePointManifestEntry {
  const base: SharePointManifestEntry = {
    file_id: 'sp-file-1',
    drive_id: 'lib-1',
    file_name: 'proposal.pptx',
    parent_path: '/Shared Documents',
    size_bytes: 4096,
    change_type: 'updated',
    backup_at: '2025-03-15T10:00:00.000Z',
    storage_key: 'sharepoint/data/site-1/def456',
    checksum: '0398517bbb3279028c12e29443c51d33698a9aca40da07df68da5a138c8325a7',
  };
  return apply_overrides(base, overrides);
}

function make_manifest(
  entries: SharePointManifestEntry[],
  overrides: Overrides<SharePointSnapshotManifest> = {},
): SharePointSnapshotManifest {
  const base: SharePointSnapshotManifest = {
    id: 'manifest-sp-1',
    tenant_id: 'tenant-1',
    total_size_bytes: entries.reduce((sum, e) => sum + e.size_bytes, 0),
    snapshot_id: 'sp-snap-1',
    site_id: 'site-1',
    created_at: new Date('2025-03-15T10:00:00Z'),
    total_files: entries.length,
    entries,
  };
  return apply_overrides(base, overrides);
}

describe('SharePointSaveService', () => {
  let container: Container;
  let mock_context: TenantContext;
  let mock_manifests: SharePointManifestRepository;
  let service: SharePointSaveService;

  beforeEach(() => {
    container = new Container();

    mock_context = {
      storage: {
        get: vi.fn().mockResolvedValue(Buffer.from('encrypted-sp-content')),
        put: vi.fn(),
        exists: vi.fn(),
        delete: vi.fn(),
      },
      decrypt: vi.fn((buf: Buffer) => buf),
      encrypt: vi.fn((buf: Buffer) => buf),
      destroy: vi.fn(),
    } as unknown as TenantContext;

    const mock_factory: TenantContextFactory = {
      create: vi.fn().mockResolvedValue(mock_context),
      create_readonly: vi.fn().mockResolvedValue(mock_context),
      create_storage_only: vi.fn().mockResolvedValue(mock_context),
    };

    mock_manifests = {
      find_by_snapshot: vi.fn(),
      list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
      ...drive_chain_reads('sharepoint'),
      list_manifests: vi.fn().mockResolvedValue([]),
      save_manifest: vi.fn(),
    } as unknown as SharePointManifestRepository;

    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(mock_factory);
    container.bind(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN).toConstantValue(mock_manifests);
    container.bind(SharePointSaveService).toSelf();

    service = container.get(SharePointSaveService);
  });

  describe('save_snapshot', () => {
    it('saves files from a snapshot to a zip archive', async () => {
      const entries = [
        make_entry(),
        make_entry({ file_id: 'sp-file-2', file_name: 'report.docx' }),
      ];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        output_path: '/tmp/sp-test-save.zip',
      });

      expect(result.snapshot_id).toBe('sp-snap-1');
      expect(result.files_saved).toBe(2);
      expect(result.files_skipped).toBe(0);
      expect(result.errors).toHaveLength(0);
      expect(result.output_path).toBe('/tmp/sp-test-save.zip');
    });

    // #173: a delta snapshot lists only what changed, so an export that reads one manifest loses
    // every file whose last change was an earlier run.
    it('exports a file carried over from an older snapshot', async () => {
      const newest = make_manifest([make_entry({ file_id: 'sp-file-1' })], {
        snapshot_id: 'sp-snap-2',
        created_at: new Date('2025-03-16T10:00:00Z'),
      });
      const older = make_manifest([make_entry({ file_id: 'sp-file-2', file_name: 'report.docx' })]);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(newest);
      vi.mocked(mock_manifests.list_readable_snapshots_by_site).mockResolvedValue(
        readable_manifests([newest, older]),
      );

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-2',
        output_path: '/tmp/sp-test-save.zip',
      });

      expect(result.files_saved).toBe(2);
    });

    it('does not export a file the newest snapshot records as deleted', async () => {
      const newest = make_manifest(
        [make_entry({ file_id: 'sp-file-2', change_type: 'deleted', storage_key: undefined })],
        { snapshot_id: 'sp-snap-2', created_at: new Date('2025-03-16T10:00:00Z') },
      );
      const older = make_manifest([make_entry({ file_id: 'sp-file-2', file_name: 'report.docx' })]);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(newest);
      vi.mocked(mock_manifests.list_readable_snapshots_by_site).mockResolvedValue(
        readable_manifests([newest, older]),
      );

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-2',
        output_path: '/tmp/sp-test-save.zip',
      });

      expect(result.files_saved).toBe(0);
    });

    it('returns empty result when no restorable entries', async () => {
      const entries = [make_entry({ change_type: 'deleted', storage_key: undefined })];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
      });

      expect(result.files_saved).toBe(0);
      expect(result.files_skipped).toBe(0);
    });

    it('throws when manifest not found', async () => {
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(undefined);

      await expect(
        service.save_snapshot('test-tenant', 'site-1', { snapshot_id: 'sp-snap-bad' }),
      ).rejects.toThrow('No SharePoint manifest found for snapshot sp-snap-bad');
    });

    it('filters entries by file_filter (file ID)', async () => {
      const entries = [
        make_entry({ file_id: 'sp-file-1', file_name: 'proposal.pptx' }),
        make_entry({ file_id: 'sp-file-2', file_name: 'report.docx' }),
      ];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        file_filter: ['sp-file-1'],
        output_path: '/tmp/filtered.zip',
      });

      expect(result.files_saved).toBe(1);
    });

    it('filters entries by file_filter (full path, case-insensitive)', async () => {
      const entries = [
        make_entry({ file_id: 'sp-file-1', parent_path: '/Docs', file_name: 'A.xlsx' }),
        make_entry({ file_id: 'sp-file-2', parent_path: '/Docs', file_name: 'B.xlsx' }),
      ];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        file_filter: ['/docs/a.xlsx'],
        output_path: '/tmp/path-filter.zip',
      });

      expect(result.files_saved).toBe(1);
    });

    it('skips a file whose object is missing', async () => {
      const entries = [make_entry()];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);
      vi.mocked(mock_context.storage.get).mockRejectedValue(
        Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }),
      );

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        output_path: '/tmp/fail.zip',
      });

      expect(result.files_saved).toBe(0);
      expect(result.files_skipped).toBe(1);
    });

    it('generates default output path when not specified', async () => {
      const entries = [make_entry()];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
      });

      expect(result.output_path).toMatch(/^sharepoint-sp-snap-1-/);
      expect(result.output_path).toMatch(/\.zip$/);
    });

    it('skips integrity check when skip_integrity_check is true', async () => {
      const entries = [make_entry({ checksum: 'wrong-checksum' })];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        skip_integrity_check: true,
        output_path: '/tmp/no-verify.zip',
      });

      expect(result.files_saved).toBe(1);
      expect(result.integrity_failures).toHaveLength(0);
    });

    it('excludes deleted entries and entries without storage_key', async () => {
      const entries = [
        make_entry({ file_id: 'f-live', change_type: 'updated' }),
        make_entry({ file_id: 'f-del', change_type: 'deleted' }),
        make_entry({ file_id: 'f-nokey', change_type: 'created', storage_key: undefined }),
      ];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        output_path: '/tmp/exclude.zip',
      });

      expect(result.files_saved).toBe(1);
    });
    it('stops between files and returns partial counts when interrupted', async () => {
      let interrupted = false;
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(
        make_manifest([
          make_entry({ file_id: 'f1', file_name: 'one.docx' }),
          make_entry({ file_id: 'f2', file_name: 'two.docx' }),
        ]),
      );
      const on_progress = vi.fn((event: { phase: string; processed: number }) => {
        if (event.phase === 'processing' && event.processed === 1) interrupted = true;
      });

      const result = await service.save_snapshot('test-tenant', 'site-1', {
        snapshot_id: 'sp-snap-1',
        output_path: '/tmp/interrupted.zip',
        on_progress,
        should_interrupt: () => interrupted,
      });

      expect(result).toMatchObject({ files_saved: 1, files_skipped: 0, interrupted: true });
      expect(mock_context.storage.get).toHaveBeenCalledTimes(1);
      expect(on_progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ phase: 'interrupted' }),
      );
    });
  });
});
