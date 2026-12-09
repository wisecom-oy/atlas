import { outlook_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import 'reflect-metadata';
import { vi } from 'vitest';
import { Container } from 'inversify';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import {
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
} from '@wisecom/atlas-types';
import type { MailboxConnector, MailMessage, DeltaSyncResult } from '@wisecom/atlas-types';
import type { ManifestRepository, MailboxDeltaCursorRepository } from '@wisecom/atlas-types';
import type { TenantContext, TenantContextFactory } from '@wisecom/atlas-types';
import type { ObjectStorage } from '@wisecom/atlas-types';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { stub_tenant_create_decipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-decipher';
import {
  latest_readable,
  readable_manifests,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import {
  stub_owner_leases,
  type StubOwnerLeases,
} from '@wisecom/atlas-types/testing/stub-owner-leases';

export function make_message(id: string, body: string, has_attachments = false): MailMessage {
  const raw = Buffer.from(body);
  return {
    message_id: id,
    folder_id: 'folder-1',
    subject: `Subject ${id}`,
    received_at: new Date(),
    size_bytes: raw.length,
    raw_body: raw,
    has_attachments,
  };
}

export function make_delta(
  messages: MailMessage[],
  delta_link = 'https://delta/link',
): DeltaSyncResult {
  return { messages, removed_ids: [], delta_link, delta_reset: false };
}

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

function make_mock_context(storage?: ObjectStorage): TenantContext {
  const resolved_storage = storage ?? make_mock_storage();
  return {
    tenant_id: 'test-tenant',
    storage: resolved_storage,
    encrypt: vi.fn((data: Buffer) => Buffer.concat([Buffer.from('E'), data])),
    decrypt: vi.fn((data: Buffer) => data.subarray(1)),
    create_cipher: stub_tenant_create_cipher,
    create_content_hmac: stub_tenant_create_content_hmac,
    create_decipher: stub_tenant_create_decipher,
    destroy: vi.fn(),
  };
}

export interface MailboxSyncHarness {
  readonly service: MailboxSyncService;
  readonly mock_connector: MailboxConnector;
  readonly mock_context: TenantContext;
  readonly mock_manifests: ManifestRepository;
  readonly mock_cursors: MailboxDeltaCursorRepository;
  /** The mailbox lease the service takes, for asserting when it is taken, checked and released. */
  readonly leases: StubOwnerLeases;
}

export function create_mailbox_sync_harness(): MailboxSyncHarness {
  const mock_context = make_mock_context();
  const mock_connector: MailboxConnector = {
    list_mailboxes: vi.fn().mockResolvedValue([]),
    mailbox_exists: vi.fn().mockResolvedValue(true),
    list_mail_folders: vi.fn().mockResolvedValue([
      {
        folder_id: 'folder-1',
        display_name: 'Inbox',
        folder_path: 'Inbox',
        total_item_count: 10,
      },
    ]),
    fetch_delta: vi.fn().mockResolvedValue(make_delta([])),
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

  const mock_factory: TenantContextFactory = {
    create: vi.fn().mockResolvedValue(mock_context),
    create_readonly: vi.fn().mockResolvedValue(mock_context),
    create_storage_only: vi.fn().mockResolvedValue(mock_context),
  };

  const mock_cursors: MailboxDeltaCursorRepository = {
    load: vi.fn().mockResolvedValue(undefined),
    save: vi.fn(),
  };

  const container = new Container();
  container.bind(MAILBOX_CONNECTOR_TOKEN).toConstantValue(mock_connector);
  container.bind(MANIFEST_REPOSITORY_TOKEN).toConstantValue(mock_manifests);
  container.bind(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN).toConstantValue(mock_cursors);
  container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(mock_factory);
  const leases = stub_owner_leases();
  container.bind(OWNER_LEASE_TOKEN).toConstantValue(leases.leases);
  container.bind(MailboxSyncService).toSelf();

  return {
    service: container.get(MailboxSyncService),
    mock_connector,
    mock_context,
    mock_manifests,
    mock_cursors,
    leases,
  };
}
