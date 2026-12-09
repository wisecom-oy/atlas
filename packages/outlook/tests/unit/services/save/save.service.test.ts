import { outlook_stub_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { PassThrough } from 'node:stream';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { SaveService } from '@/services/save/save.service';
import { save_entries_to_archive } from '@/services/save/save-entry-processor';
import {
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import type { MailboxConnector } from '@wisecom/atlas-types';
import type { ManifestRepository } from '@wisecom/atlas-types';
import type { TenantContext, TenantContextFactory } from '@wisecom/atlas-types';
import type { Manifest, ManifestEntry } from '@wisecom/atlas-types';

vi.mock('@/services/save/save-entry-processor', () => ({
  save_entries_to_archive: vi.fn().mockResolvedValue({
    saved_count: 2,
    attachment_count: 1,
    error_count: 0,
    errors: [],
    output_path: 'test.zip',
    total_bytes: 1024,
    integrity_failures: [],
    processed: 2,
    interrupted: false,
  }),
}));

function make_entry(id: string, folder_id: string): ManifestEntry {
  return {
    object_id: id,
    storage_key: `data/user/${id}`,
    checksum: 'abc',
    size_bytes: 100,
    subject: `Subject ${id}`,
    folder_id,
  };
}

function make_manifest(
  entries: ManifestEntry[],
  opts?: { snapshot_id?: string; owner_id?: string; created_at?: Date },
): Manifest {
  return {
    id: 'manifest-1',
    tenant_id: 'test-tenant',
    owner_id: opts?.owner_id ?? 'user@test.com',
    snapshot_id: opts?.snapshot_id ?? 'snap-1',
    created_at: opts?.created_at ?? new Date(),
    total_objects: entries.length,
    total_size_bytes: entries.reduce((s, e) => s + e.size_bytes, 0),
    delta_links: {},
    entries,
  };
}

describe('SaveService', () => {
  let container: Container;
  let mock_context: TenantContext;
  let mock_manifests: ManifestRepository;
  let mock_connector: MailboxConnector;
  let service: SaveService;

  beforeEach(() => {
    container = new Container();

    mock_context = {
      storage: {
        get: vi.fn().mockResolvedValue(Buffer.from('encrypted')),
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
      list_all_manifests: vi.fn().mockResolvedValue([]),
      list_by_owner: vi.fn().mockResolvedValue([]),
      save: vi.fn(),
      list_snapshots: vi.fn().mockResolvedValue([]),
      delete_snapshot: vi.fn(),
      ...outlook_stub_chain_reads(),
    } as unknown as ManifestRepository;

    mock_connector = {
      list_mailboxes: vi.fn().mockResolvedValue([]),
      mailbox_exists: vi.fn().mockResolvedValue(true),
      list_mail_folders: vi.fn().mockResolvedValue([
        { folder_id: 'f1', display_name: 'Inbox', folder_path: 'Inbox' },
        { folder_id: 'f2', display_name: 'Sent Items', folder_path: 'Sent Items' },
      ]),
      fetch_delta: vi.fn(),
      fetch_message: vi.fn(),
      fetch_attachments: vi.fn(),
    } as unknown as MailboxConnector;

    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(mock_factory);
    container.bind(MANIFEST_REPOSITORY_TOKEN).toConstantValue(mock_manifests);
    container.bind(MAILBOX_CONNECTOR_TOKEN).toConstantValue(mock_connector);
    container.bind(SaveService).toSelf();

    service = container.get(SaveService);
  });

  describe('save_snapshot', () => {
    it('saves messages from a snapshot', async () => {
      const entries = [make_entry('msg-1', 'f1'), make_entry('msg-2', 'f1')];
      const manifest = make_manifest(entries);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'snap-1');

      expect(result.saved_count).toBe(2);
      expect(result.snapshot_id).toBe('snap-1');
    });

    it('exports messages captured by earlier snapshots in the chain (#432)', async () => {
      const first = make_manifest([make_entry('msg-1', 'f1'), make_entry('msg-2', 'f1')], {
        created_at: new Date('2026-01-01'),
      });
      const delta = make_manifest([make_entry('msg-3', 'f1')], {
        snapshot_id: 'snap-2',
        created_at: new Date('2026-01-02'),
      });
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(delta);
      vi.mocked(mock_manifests.list_by_owner).mockResolvedValue([first, delta]);

      await service.save_snapshot('test-tenant', 'snap-2');

      const groups = vi.mocked(save_entries_to_archive).mock.lastCall?.[1];
      const saved = [...(groups?.values() ?? [])].flat().map((e) => e.object_id);
      expect(saved.sort()).toEqual(['msg-1', 'msg-2', 'msg-3']);
    });

    it('returns partial counts when interrupted between entries', async () => {
      const manifest = make_manifest([make_entry('msg-1', 'f1'), make_entry('msg-2', 'f1')]);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);
      let interrupted = false;
      vi.mocked(save_entries_to_archive).mockImplementationOnce(async (...args) => {
        const dashboard = args[0].dashboard;
        const is_interrupted = args[2];
        dashboard.update_total(1, 2, 1, 1);
        interrupted = true;
        expect(is_interrupted()).toBe(true);
        return {
          saved_count: 1,
          attachment_count: 0,
          error_count: 0,
          errors: [],
          output_path: 'test.zip',
          total_bytes: 512,
          integrity_failures: [],
          processed: 1,
          interrupted: true,
        };
      });
      const on_progress = vi.fn();

      const result = await service.save_snapshot('test-tenant', 'snap-1', {
        should_interrupt: () => interrupted,
        on_progress,
      });

      expect(result.saved_count).toBe(1);
      expect(result.interrupted).toBe(true);
      expect(on_progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ operation: 'save', workload: 'outlook', phase: 'interrupted' }),
      );
    });

    it('keeps terminal progress monotonic when an entry fails', async () => {
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(
        make_manifest([make_entry('msg-1', 'f1')]),
      );
      vi.mocked(save_entries_to_archive).mockResolvedValueOnce({
        saved_count: 0,
        attachment_count: 0,
        error_count: 1,
        errors: ['failed'],
        output_path: 'test.zip',
        total_bytes: 0,
        integrity_failures: [],
        processed: 1,
        interrupted: false,
      });
      const on_progress = vi.fn();

      await service.save_snapshot('test-tenant', 'snap-1', { on_progress });

      expect(on_progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ phase: 'completed', processed: 1 }),
      );
    });

    it('returns empty result when no entries', async () => {
      const manifest = make_manifest([]);
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(manifest);

      const result = await service.save_snapshot('test-tenant', 'snap-1');

      expect(result.saved_count).toBe(0);
    });

    it('destroys the stream when the requested snapshot has no manifest', async () => {
      const sink = new PassThrough();
      vi.mocked(mock_manifests.find_by_snapshot).mockResolvedValue(
        undefined as unknown as Manifest,
      );

      await expect(
        service.save_snapshot('test-tenant', 'snap-bad', { output: sink }),
      ).rejects.toThrow('No manifest found');

      expect(sink.destroyed).toBe(true);
      expect(sink.writableEnded).toBe(false);
    });
  });

  describe('save_mailbox', () => {
    it('merges snapshots and saves messages', async () => {
      const entries = [make_entry('msg-1', 'f1')];
      const manifest = make_manifest(entries, { owner_id: 'user@test.com' });
      vi.mocked(mock_manifests.list_by_owner).mockResolvedValue([manifest]);

      const result = await service.save_mailbox('test-tenant', 'user@test.com');

      expect(mock_manifests.list_by_owner).toHaveBeenCalledWith(mock_context, 'user@test.com');
      expect(result.saved_count).toBe(2);
    });

    it('reads the lowercase storage prefix for an upper-case object ID (#511)', async () => {
      const owner_id = '00000000-0000-0000-0000-00000000abcd';
      const manifest = make_manifest([make_entry('msg-1', 'f1')], { owner_id });
      vi.mocked(mock_manifests.list_by_owner).mockResolvedValue([manifest]);

      const result = await service.save_mailbox('test-tenant', owner_id.toUpperCase());

      expect(mock_manifests.list_by_owner).toHaveBeenCalledWith(mock_context, owner_id);
      expect(result.saved_count).toBe(2);
    });

    it('returns empty result when no snapshots', async () => {
      vi.mocked(mock_manifests.list_by_owner).mockResolvedValue([]);

      const result = await service.save_mailbox('test-tenant', 'user@test.com');

      expect(result.saved_count).toBe(0);
    });
  });
});
