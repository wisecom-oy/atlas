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
  type MailboxConnector,
  type ManifestRepository,
  type TenantContext,
  type TenantContextFactory,
  type ObjectStorage,
} from '@wisecom/atlas-types';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { stub_tenant_create_decipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-decipher';
import {
  latest_readable,
  readable_manifests,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

function make_mock_storage(): ObjectStorage {
  return {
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
    probe_immutability: vi.fn().mockResolvedValue({
      bucket: 'test-bucket',
      reachable: true,
      versioning_enabled: true,
      object_lock_enabled: true,
      mode_supported: true,
    }),
  };
}

describe('MailboxSyncService object lock', () => {
  let mock_connector: MailboxConnector;
  let mock_context: TenantContext;
  let service: MailboxSyncService;

  beforeEach(() => {
    mock_context = {
      tenant_id: 'test-tenant',
      storage: make_mock_storage(),
      encrypt: vi.fn((data: Buffer) => Buffer.concat([Buffer.from('E'), data])),
      decrypt: vi.fn((data: Buffer) => data.subarray(1)),
      create_cipher: stub_tenant_create_cipher,
      create_content_hmac: stub_tenant_create_content_hmac,
      create_decipher: stub_tenant_create_decipher,
      destroy: vi.fn(),
    };

    const message = {
      message_id: 'msg-1',
      folder_id: 'folder-1',
      subject: 'Subject',
      received_at: new Date(),
      size_bytes: 10,
      raw_body: Buffer.from('immutable content'),
      has_attachments: false,
    };

    mock_connector = {
      list_mailboxes: vi.fn().mockResolvedValue([]),
      mailbox_exists: vi.fn().mockResolvedValue(true),
      list_mail_folders: vi
        .fn()
        .mockResolvedValue([{ folder_id: 'folder-1', display_name: 'Inbox', total_item_count: 1 }]),
      fetch_delta: vi.fn().mockResolvedValue({
        messages: [message],
        removed_ids: [],
        delta_link: 'delta',
        delta_reset: false,
      }),
      fetch_message: vi.fn(),
      fetch_attachments: vi.fn().mockResolvedValue([]),
    };

    const mock_manifests: ManifestRepository = {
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

    const factory: TenantContextFactory = {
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
    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(factory);
    container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
    container.bind(MailboxSyncService).toSelf();
    service = container.get(MailboxSyncService);
  });

  it('skips upload for deduplicated content even when Object Lock is active', async () => {
    vi.mocked(mock_context.storage.exists as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await service.sync_mailbox('t', 'user@test.com', {
      object_lock_policy: {
        mode: 'GOVERNANCE',
        retain_until: '2026-04-08T12:00:00.000Z',
      },
    });

    await service.sync_mailbox('t', 'user@test.com', {
      object_lock_policy: {
        mode: 'GOVERNANCE',
        retain_until: '2026-06-08T12:00:00.000Z',
      },
    });

    expect(mock_context.storage.put).toHaveBeenCalledTimes(1);
  });

  it('stores requested and effective object lock policy in manifest', async () => {
    const result = await service.sync_mailbox('t', 'user@test.com', {
      object_lock_policy: {
        mode: 'GOVERNANCE',
        retain_until: '2026-04-08T12:00:00.000Z',
      },
      object_lock_request: {
        mode: 'GOVERNANCE',
        retention_days: 30,
      },
    });

    expect(result.manifest.object_lock).toEqual({
      requested: {
        mode: 'GOVERNANCE',
        retention_days: 30,
      },
      effective: {
        mode: 'GOVERNANCE',
        retain_until: '2026-04-08T12:00:00.000Z',
      },
    });
  });
});
