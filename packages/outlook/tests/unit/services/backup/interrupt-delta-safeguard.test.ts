import { outlook_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import { MESSAGE_CAPTURE_CONCURRENCY } from '@/services/backup/message-page-capture';
import {
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import type {
  DeltaPageCallback,
  DeltaSyncResult,
  MailboxConnector,
  Manifest,
  MailFolder,
  MailMessage,
  ManifestRepository,
  MailboxDeltaCursorRepository,
  ObjectStorage,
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

// Regression tests for issue #23: a soft interrupt must never persist a delta
// link that was advanced past unprocessed messages.

function make_message(id: string): MailMessage {
  const raw = Buffer.from(`body-${id}`);
  return {
    message_id: id,
    folder_id: 'folder-1',
    subject: `Subject ${id}`,
    received_at: new Date(),
    size_bytes: raw.length,
    raw_body: raw,
    has_attachments: false,
  };
}

const FOLDER: MailFolder = {
  folder_id: 'folder-1',
  display_name: 'Inbox',
  folder_path: 'Inbox',
  total_item_count: 10,
};

const PREVIOUS_MANIFEST: Manifest = {
  id: 'old-manifest',
  tenant_id: 't',
  owner_id: 'user@test.com',
  snapshot_id: 'old-snap',
  created_at: new Date(),
  total_objects: 0,
  total_size_bytes: 0,
  delta_links: { 'folder-1': 'https://prev-delta' },
  id_format: 'immutable',
  entries: [],
};

/**
 * Simulates the real Graph adapter's paging loop: on_page per page, the
 * deltaLink is captured on the final page BEFORE the should_continue check
 * (mirrors graph-mailbox-connector execute_delta_sync), paging stops when the
 * callback returns false.
 */
function make_streaming_fetch_delta(
  pages: MailMessage[][],
  final_delta_link: string,
  after_page?: (page_num: number) => void,
) {
  return vi.fn(
    async (
      _tenant: string,
      _owner: string,
      _folder: string,
      _prev?: string,
      on_page?: DeltaPageCallback,
    ): Promise<DeltaSyncResult> => {
      let delta_link = '';
      let streamed = 0;
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i]!;
        streamed += page.length;
        if (i === pages.length - 1) delta_link = final_delta_link;
        const cont = on_page ? await on_page(i + 1, streamed, page) : true;
        after_page?.(i + 1);
        if (cont === false) break;
      }
      return { messages: [], removed_ids: [], delta_link, delta_reset: false };
    },
  );
}

describe('interrupt delta-link safeguard (issue #23)', () => {
  let storage: ObjectStorage;
  let manifests: ManifestRepository;
  let cursors: MailboxDeltaCursorRepository;
  let connector: MailboxConnector;
  let service: MailboxSyncService;

  beforeEach(() => {
    storage = {
      put: vi.fn(),
      get: vi.fn(),
      get_with_etag: vi.fn(),
      get_stream: vi.fn(),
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
      validate_object_lock_policy: vi.fn(),
      abort_incomplete_uploads: vi.fn().mockResolvedValue(0),
      probe_immutability: vi.fn().mockResolvedValue({
        bucket: 'b',
        reachable: true,
        versioning_enabled: true,
        object_lock_enabled: true,
        mode_supported: true,
      }),
    };
    const context: TenantContext = {
      tenant_id: 't',
      storage,
      encrypt: vi.fn((data: Buffer) => data),
      decrypt: vi.fn((data: Buffer) => data),
      create_cipher: stub_tenant_create_cipher,
      create_content_hmac: stub_tenant_create_content_hmac,
      create_decipher: vi.fn(),
      destroy: vi.fn(),
    };
    const factory: TenantContextFactory = {
      create: vi.fn().mockResolvedValue(context),
      create_readonly: vi.fn().mockResolvedValue(context),
      create_storage_only: vi.fn(),
    };
    manifests = {
      replace_with_baseline: vi.fn(),
      forget_snapshot_summaries: vi.fn(),
      save: vi.fn(),
      forget_snapshot_summary: vi.fn(),
      find_by_snapshot: vi.fn().mockResolvedValue(undefined),
      list_by_owner: vi.fn().mockResolvedValue([]),
      find_latest_readable: vi.fn().mockResolvedValue(latest_readable(PREVIOUS_MANIFEST)),
      list_all_manifests: vi.fn().mockResolvedValue([]),
      list_owner_ids: vi.fn().mockResolvedValue([]),
      list_readable_by_owner: vi.fn().mockResolvedValue(readable_manifests()),
      list_all_readable: vi.fn().mockResolvedValue(readable_manifests()),
      read_manifest_at: vi.fn(outlook_chain_reads(() => manifests).read_manifest_at),
      list_all_snapshot_summaries: vi.fn(),
      list_snapshot_summaries: vi.fn(outlook_chain_reads(() => manifests).list_snapshot_summaries),
    };
    connector = {
      list_mailboxes: vi.fn().mockResolvedValue([]),
      mailbox_exists: vi.fn().mockResolvedValue(true),
      list_mail_folders: vi.fn().mockResolvedValue([FOLDER]),
      fetch_delta: vi.fn(),
      fetch_message: vi.fn(),
      fetch_attachments: vi.fn().mockResolvedValue([]),
    };

    cursors = {
      load: vi.fn().mockResolvedValue(undefined),
      save: vi.fn(),
    };

    const container = new Container();
    container.bind(MAILBOX_CONNECTOR_TOKEN).toConstantValue(connector);
    container.bind(MANIFEST_REPOSITORY_TOKEN).toConstantValue(manifests);
    container.bind(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN).toConstantValue(cursors);
    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(factory);
    container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
    container.bind(MailboxSyncService).toSelf();
    service = container.get(MailboxSyncService);
  });

  /**
   * Delta links moved out of the manifest and into the cursor in #370, so this is where the
   * safeguard is now observable. The invariant is unchanged: a folder that did not finish every
   * page keeps the link it had.
   */
  function saved_delta_links(): Record<string, string> {
    const calls = vi.mocked(cursors.save).mock.calls;
    expect(calls.length).toBe(1);
    return calls[0]![1].delta_links;
  }

  it('keeps the previous delta link when interrupted after page 1 of 3', async () => {
    let interrupted = false;
    const pages = [
      [make_message('m1'), make_message('m2')],
      [make_message('m3')],
      [make_message('m4')],
    ];
    connector.fetch_delta = make_streaming_fetch_delta(pages, 'https://new-delta', (page) => {
      if (page === 1) interrupted = true;
    });

    const on_progress = vi.fn();
    const result = await service.sync_mailbox('t', 'user@test.com', {
      should_interrupt: () => interrupted,
      on_progress,
    });

    // page 1 was fully processed (2 unique bodies stored), pages 2-3 never were
    expect(vi.mocked(storage.put).mock.calls.length).toBe(2);
    expect(saved_delta_links()).toEqual({ 'folder-1': 'https://prev-delta' });
    expect(result.interrupted).toBe(true);
    expect(on_progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'backup', workload: 'outlook', phase: 'interrupted' }),
    );
  });

  it('does not persist a delta link captured on an interrupted final page', async () => {
    // Interrupt flips after the first stored message: the single (final) page
    // carries the deltaLink, which the adapter captures before the callback
    // result is evaluated - completeness gating is the only protection here.
    // The page holds more messages than are captured at once, so some are never started.
    let interrupted = false;
    vi.mocked(storage.put).mockImplementation(async () => {
      interrupted = true;
    });
    const page = Array.from({ length: MESSAGE_CAPTURE_CONCURRENCY + 2 }, (_, index) =>
      make_message(`m${index + 1}`),
    );
    connector.fetch_delta = make_streaming_fetch_delta([page], 'https://new-delta');

    await service.sync_mailbox('t', 'user@test.com', {
      should_interrupt: () => interrupted,
    });

    // The messages in flight when the interrupt landed finish; the rest are left for the next run.
    expect(vi.mocked(storage.put).mock.calls.length).toBe(MESSAGE_CAPTURE_CONCURRENCY);
    expect(saved_delta_links()).toEqual({ 'folder-1': 'https://prev-delta' });
  });

  it('persists the delta link when the interrupt lands with the whole final page in flight', async () => {
    // Every message was already being captured, and what is in flight finishes, so nothing of the
    // folder is missing and its link is safe to save.
    let interrupted = false;
    vi.mocked(storage.put).mockImplementation(async () => {
      interrupted = true;
    });
    const pages = [[make_message('m1'), make_message('m2'), make_message('m3')]];
    connector.fetch_delta = make_streaming_fetch_delta(pages, 'https://new-delta');

    const result = await service.sync_mailbox('t', 'user@test.com', {
      should_interrupt: () => interrupted,
    });

    expect(vi.mocked(storage.put).mock.calls.length).toBe(3);
    expect(saved_delta_links()).toEqual({ 'folder-1': 'https://new-delta' });
    expect(result.interrupted).toBe(true);
  });

  it('persists the new delta link when the folder completes without interrupt', async () => {
    const pages = [[make_message('m1')], [make_message('m2')]];
    connector.fetch_delta = make_streaming_fetch_delta(pages, 'https://new-delta');

    await service.sync_mailbox('t', 'user@test.com');

    expect(saved_delta_links()).toEqual({ 'folder-1': 'https://new-delta' });
  });
  it('honors cancellation requested by the finalizing progress event', async () => {
    let interrupted = false;
    connector.fetch_delta = make_streaming_fetch_delta([[make_message('m1')]], 'https://new-delta');

    const result = await service.sync_mailbox('t', 'user@test.com', {
      on_progress: (event) => {
        if (event.phase === 'finalizing') interrupted = true;
      },
      should_interrupt: () => interrupted,
    });

    expect(result.interrupted).toBe(true);
    expect(saved_delta_links()).toEqual({ 'folder-1': 'https://new-delta' });
  });
});
