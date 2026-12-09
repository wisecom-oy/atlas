import { outlook_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { MailboxStatusService } from '@/services/status/mailbox-status.service';
import { STATUS_PEEK_PAGE_SIZE } from '@/services/status/folder-delta-peek';
import {
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import type { MailboxConnector, MailFolder, DeltaSyncResult } from '@wisecom/atlas-types';
import type { ManifestRepository } from '@wisecom/atlas-types';
import type { TenantContext, TenantContextFactory } from '@wisecom/atlas-types';
import type { Manifest } from '@wisecom/atlas-types';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { stub_tenant_create_decipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-decipher';
import {
  latest_readable,
  readable_manifests,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';

function make_folder(name: string, id?: string, count = 10): MailFolder {
  return {
    folder_id: id ?? `id-${name.toLowerCase()}`,
    display_name: name,
    folder_path: name,
    total_item_count: count,
  };
}

function make_manifest(owner_id: string, delta_links: Record<string, string>): Manifest {
  return {
    id: 'manifest-1',
    tenant_id: 'test-tenant',
    owner_id,
    snapshot_id: 'snap-1',
    created_at: new Date('2026-03-15T12:00:00Z'),
    total_objects: 5,
    total_size_bytes: 1000,
    delta_links,
    id_format: 'immutable',
    entries: [],
  };
}

function make_mock_context(): TenantContext {
  return {
    tenant_id: 'test-tenant',
    storage: {
      put: vi.fn(),
      get: vi.fn(),
      delete: vi.fn(),
      delete_version: vi.fn(),
      exists: vi.fn().mockResolvedValue(false),
      list_stale: vi.fn(async () => []),
      list: vi.fn().mockResolvedValue([]),
      list_versions: vi.fn().mockResolvedValue([]),
      begin_multipart_upload: vi.fn().mockResolvedValue({
        upload_part: vi.fn(),
        complete: vi.fn(),
        abort: vi.fn(),
      }),
      copy: vi.fn(),
      get_with_etag: vi.fn(),
      get_stream: vi.fn(),
      validate_object_lock_policy: vi.fn(),
      abort_incomplete_uploads: vi.fn().mockResolvedValue(0),
      probe_immutability: vi.fn(),
    },
    encrypt: vi.fn(),
    decrypt: vi.fn(),
    create_cipher: stub_tenant_create_cipher,
    create_content_hmac: stub_tenant_create_content_hmac,
    create_decipher: stub_tenant_create_decipher,
    destroy: vi.fn(),
  };
}

function make_empty_delta(delta_link = 'https://delta/new'): DeltaSyncResult {
  return { messages: [], removed_ids: [], delta_link, delta_reset: false };
}

describe('MailboxStatusService', () => {
  let mock_connector: MailboxConnector;
  let mock_manifests: ManifestRepository;
  let mock_context: TenantContext;
  let service: MailboxStatusService;

  beforeEach(() => {
    mock_context = make_mock_context();

    mock_connector = {
      list_mailboxes: vi.fn().mockResolvedValue([]),
      mailbox_exists: vi.fn().mockResolvedValue(true),
      list_mail_folders: vi.fn().mockResolvedValue([make_folder('Inbox', 'f1')]),
      fetch_delta: vi.fn().mockResolvedValue(make_empty_delta()),
      fetch_message: vi.fn(),
      fetch_attachments: vi.fn().mockResolvedValue([]),
    };

    mock_manifests = {
      replace_with_baseline: vi.fn(),
      forget_snapshot_summaries: vi.fn(),
      save: vi.fn(),
      forget_snapshot_summary: vi.fn(),
      find_by_snapshot: vi.fn().mockResolvedValue(undefined),
      list_by_owner: vi.fn().mockResolvedValue([]),
      find_latest_readable: vi.fn().mockResolvedValue(latest_readable(undefined)),
      list_all_manifests: vi.fn().mockResolvedValue([]),
      list_owner_ids: vi.fn().mockResolvedValue([]),
      list_readable_by_owner: vi.fn().mockResolvedValue(readable_manifests()),
      list_all_readable: vi.fn().mockResolvedValue(readable_manifests()),
      read_manifest_at: vi.fn(outlook_chain_reads(() => mock_manifests).read_manifest_at),
      list_all_snapshot_summaries: vi.fn(),
      list_snapshot_summaries: vi.fn(
        outlook_chain_reads(() => mock_manifests).list_snapshot_summaries,
      ),
    };

    const mock_factory: TenantContextFactory = {
      create: vi.fn().mockResolvedValue(mock_context),
      create_readonly: vi.fn().mockResolvedValue(mock_context),
      create_storage_only: vi.fn().mockResolvedValue(mock_context),
    };

    const container = new Container();
    container.bind(MAILBOX_CONNECTOR_TOKEN).toConstantValue(mock_connector);
    container.bind(MANIFEST_REPOSITORY_TOKEN).toConstantValue(mock_manifests);
    container
      .bind(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN)
      .toConstantValue({ load: vi.fn().mockResolvedValue(undefined), save: vi.fn() });
    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(mock_factory);
    container.bind(MailboxStatusService).toSelf();

    service = container.get(MailboxStatusService);
  });

  it('throws when mailbox does not exist', async () => {
    vi.mocked(mock_connector.mailbox_exists).mockResolvedValue(false);

    await expect(service.check_mailbox_status('t', 'nobody@test.com')).rejects.toThrow(
      'does not exist in the tenant',
    );
  });

  it('reports never-backed-up folders when no manifest exists', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Sent', 'f2'),
    ]);

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.last_backup_at).toBeUndefined();
    expect(result.last_snapshot_id).toBeUndefined();
    expect(result.is_up_to_date).toBe(false);
    expect(result.folders).toHaveLength(2);
    expect(result.folders[0]!.has_backup).toBe(false);
    expect(result.folders[1]!.has_backup).toBe(false);
    expect(mock_connector.fetch_delta).not.toHaveBeenCalled();
  });

  it('reports a damaged head manifest by key instead of failing (issue #631)', async () => {
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue({
      manifest: undefined,
      unreadable_keys: ['manifests/user@test.com/snap-head.json'],
    });

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.unreadable_keys).toEqual(['manifests/user@test.com/snap-head.json']);
    expect(result.last_snapshot_id).toBeUndefined();
  });

  it('reports up-to-date when delta returns no changes', async () => {
    const manifest = make_manifest('user@test.com', { f1: 'https://delta/link1' });
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue(latest_readable(manifest));
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([make_folder('Inbox', 'f1')]);

    vi.mocked(mock_connector.fetch_delta).mockImplementation(
      async (_mailbox, _f, _link, on_page) => {
        on_page?.(1, 0, []);
        return {
          messages: [],
          removed_ids: [],
          delta_link: 'https://delta/new',
          delta_reset: false,
        };
      },
    );

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.is_up_to_date).toBe(true);
    expect(result.total_pending_changes).toBe(0);
    expect(result.folders[0]!.is_up_to_date).toBe(true);
    expect(result.folders[0]!.has_backup).toBe(true);
    expect(result.last_backup_at).toEqual(new Date('2026-03-15T12:00:00Z'));
    expect(result.last_snapshot_id).toBe('snap-1');
  });

  it('reports pending changes when delta has new messages', async () => {
    const manifest = make_manifest('user@test.com', { f1: 'https://delta/link1' });
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue(latest_readable(manifest));
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([make_folder('Inbox', 'f1')]);

    const fake_msg = {
      message_id: 'msg-1',
      folder_id: 'f1',
      subject: 'New',
      received_at: new Date(),
      size_bytes: 100,
      raw_body: Buffer.from('x'),
      has_attachments: false,
    };

    vi.mocked(mock_connector.fetch_delta).mockImplementation(
      async (_mailbox, _f, _link, on_page) => {
        on_page?.(1, 1, [fake_msg]);
        return {
          messages: [],
          removed_ids: [],
          delta_link: 'https://delta/new',
          delta_reset: false,
        };
      },
    );

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.is_up_to_date).toBe(false);
    expect(result.total_pending_changes).toBe(1);
    expect(result.folders[0]!.pending_new).toBe(1);
  });

  it('reports pending removals from delta removed_ids', async () => {
    const manifest = make_manifest('user@test.com', { f1: 'https://delta/link1' });
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue(latest_readable(manifest));
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([make_folder('Inbox', 'f1')]);

    vi.mocked(mock_connector.fetch_delta).mockImplementation(
      async (_mailbox, _f, _link, on_page) => {
        on_page?.(1, 0, []);
        return {
          messages: [],
          removed_ids: ['del-1', 'del-2'],
          delta_link: 'https://delta/new',
          delta_reset: false,
        };
      },
    );

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.is_up_to_date).toBe(false);
    expect(result.total_pending_changes).toBe(2);
    expect(result.folders[0]!.pending_removed).toBe(2);
  });

  it('handles mixed backed-up and never-backed-up folders', async () => {
    const manifest = make_manifest('user@test.com', { f1: 'https://delta/link1' });
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue(latest_readable(manifest));
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Archive', 'f2'),
    ]);

    vi.mocked(mock_connector.fetch_delta).mockImplementation(
      async (_mailbox, _f, _link, on_page) => {
        on_page?.(1, 0, []);
        return make_empty_delta();
      },
    );

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.is_up_to_date).toBe(false);
    expect(result.folders[0]!.has_backup).toBe(true);
    expect(result.folders[0]!.is_up_to_date).toBe(true);
    expect(result.folders[1]!.has_backup).toBe(false);
    expect(result.folders[1]!.is_up_to_date).toBe(false);
  });

  it('gracefully handles delta peek errors for individual folders', async () => {
    const manifest = make_manifest('user@test.com', {
      f1: 'https://delta/link1',
      f2: 'https://delta/link2',
    });
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue(latest_readable(manifest));
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Sent', 'f2'),
    ]);

    vi.mocked(mock_connector.fetch_delta)
      .mockImplementationOnce(async (_mailbox, _f, _link, on_page) => {
        on_page?.(1, 0, []);
        return make_empty_delta();
      })
      .mockRejectedValueOnce(new Error('Network timeout'));

    const result = await service.check_mailbox_status('t', 'user@test.com');

    expect(result.folders[0]!.is_up_to_date).toBe(true);
    expect(result.folders[1]!.has_backup).toBe(true);
    expect(result.folders[1]!.is_up_to_date).toBe(false);
    expect(result.folders[1]!.peek_error).toBe('Error: Network timeout');
    // A failed folder reports zero pending; the roll-up must still not call it current (#630).
    expect(result.total_pending_changes).toBe(0);
    expect(result.is_up_to_date).toBe(false);
  });

  it('reads the delta at the status page size from the saved link', async () => {
    const manifest = make_manifest('user@test.com', { f1: 'https://delta/saved' });
    vi.mocked(mock_manifests.find_latest_readable).mockResolvedValue(latest_readable(manifest));
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([make_folder('Inbox', 'f1')]);

    await service.check_mailbox_status('t', 'user@test.com');

    expect(mock_connector.fetch_delta).toHaveBeenCalledWith(
      { tenant_id: 't', mailbox_id: 'user@test.com' },
      'f1',
      'https://delta/saved',
      expect.any(Function),
      STATUS_PEEK_PAGE_SIZE,
    );
  });
});
