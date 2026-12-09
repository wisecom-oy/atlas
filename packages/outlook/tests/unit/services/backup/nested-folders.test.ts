import { outlook_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import {
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  ListingIncompleteError,
  NotFoundError,
} from '@wisecom/atlas-types';
import type {
  MailboxConnector,
  MailFolder,
  ManifestRepository,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import {
  latest_readable,
  readable_manifests,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

function make_folder(path: string, id: string): MailFolder {
  const segments = path.split('/');
  return {
    folder_id: id,
    display_name: segments[segments.length - 1]!,
    folder_path: path,
    total_item_count: 10,
  };
}

function make_mock_context(): TenantContext {
  return {
    tenant_id: 't',
    storage: {
      put: vi.fn(),
      get: vi.fn(),
      exists: vi.fn().mockResolvedValue(false),
      list: vi.fn().mockResolvedValue([]),
      delete: vi.fn(),
    },
    encrypt: vi.fn((data: Buffer) => Buffer.concat([Buffer.from([0]), data])),
    decrypt: vi.fn((data: Buffer) => data.subarray(1)),
    create_cipher: stub_tenant_create_cipher,
    create_content_hmac: stub_tenant_create_content_hmac,
    destroy: vi.fn(),
  } as unknown as TenantContext;
}

/** Folder ids passed to fetch_delta, in call order. */
function synced_folder_ids(connector: MailboxConnector): unknown[] {
  return vi.mocked(connector.fetch_delta).mock.calls.map((c) => c[1]);
}

describe('MailboxSyncService - nested folders', () => {
  let mock_connector: MailboxConnector;
  let mock_manifests: ManifestRepository;
  let service: MailboxSyncService;

  beforeEach(() => {
    mock_connector = {
      list_mailboxes: vi.fn().mockResolvedValue([]),
      mailbox_exists: vi.fn().mockResolvedValue(true),
      list_mail_folders: vi.fn().mockResolvedValue([]),
      fetch_delta: vi.fn().mockResolvedValue({
        messages: [],
        removed_ids: [],
        delta_link: 'link',
        delta_reset: false,
      }),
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
    const mock_factory = {
      create: vi.fn().mockResolvedValue(make_mock_context()),
      create_readonly: vi.fn().mockResolvedValue(make_mock_context()),
    } as unknown as TenantContextFactory;

    const container = new Container();
    container.bind(MAILBOX_CONNECTOR_TOKEN).toConstantValue(mock_connector);
    container.bind(MANIFEST_REPOSITORY_TOKEN).toConstantValue(mock_manifests);
    container
      .bind(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN)
      .toConstantValue({ load: vi.fn().mockResolvedValue(undefined), save: vi.fn() });
    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(mock_factory);
    container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
    container.bind(MailboxSyncService).toSelf();

    service = container.get(MailboxSyncService);
  });

  it('backs up folders at every nesting level', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Inbox/Projects', 'f2'),
      make_folder('Inbox/Projects/2026', 'f3'),
    ]);

    await service.sync_mailbox('t', 'user@test.com');

    expect(synced_folder_ids(mock_connector)).toEqual(['f1', 'f2', 'f3']);
  });

  it('fails before reading or writing anything when the folder listing ends early (issue #853)', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockRejectedValue(
      new ListingIncompleteError('mail folders', 1, 2),
    );

    await expect(service.sync_mailbox('t', 'user@test.com')).rejects.toBeInstanceOf(
      ListingIncompleteError,
    );

    expect(mock_connector.fetch_delta).not.toHaveBeenCalled();
    expect(mock_manifests.save).not.toHaveBeenCalled();
  });

  it('selecting a parent folder includes its whole subtree', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Inbox/Projects', 'f2'),
      make_folder('Inbox/Projects/2026', 'f3'),
      make_folder('Archive', 'f4'),
    ]);

    await service.sync_mailbox('t', 'user@test.com', { folder_filter: ['Inbox'] });

    expect(synced_folder_ids(mock_connector)).toEqual(['f1', 'f2', 'f3']);
  });

  it('selects one nested folder by its full path', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Inbox/Projects', 'f2'),
      make_folder('Archive/Projects', 'f3'),
    ]);

    await service.sync_mailbox('t', 'user@test.com', { folder_filter: ['Inbox/Projects'] });

    expect(synced_folder_ids(mock_connector)).toEqual(['f2']);
  });

  it('fails before syncing messages when no selector matches a folder (issue #707)', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([make_folder('Inbox', 'f1')]);

    const run = service.sync_mailbox('t', 'user@test.com', { folder_filter: ['Inbox/Nope'] });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow('"Inbox/Nope"');
    expect(synced_folder_ids(mock_connector)).toEqual([]);
  });

  it('backs up the matches and reports an unmatched selector as a folder error', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      make_folder('Inbox', 'f1'),
      make_folder('Archive', 'f2'),
    ]);

    const result = await service.sync_mailbox('t', 'user@test.com', {
      folder_filter: ['Archive', 'Nope'],
    });

    expect(synced_folder_ids(mock_connector)).toEqual(['f2']);
    expect(result.summary.folder_errors).toEqual([
      'Folder "Nope" not found. Available: Inbox, Archive',
    ]);
  });

  it('selects a localised well-known folder and its subtree by its well-known name', async () => {
    vi.mocked(mock_connector.list_mail_folders).mockResolvedValue([
      { ...make_folder('Saapuneet', 'f1'), well_known_name: 'inbox' },
      make_folder('Saapuneet/Projects', 'f2'),
      make_folder('Archive', 'f3'),
    ]);

    await service.sync_mailbox('t', 'user@test.com', { folder_filter: ['Inbox'] });

    expect(synced_folder_ids(mock_connector)).toEqual(['f1', 'f2']);
  });
});
