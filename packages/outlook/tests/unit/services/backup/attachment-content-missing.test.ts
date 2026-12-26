import { describe, expect, it, vi } from 'vitest';
import type {
  BackupProgressReporter,
  MailMessage,
  MailboxConnector,
  MessageAttachment,
  TenantContext,
} from '@wisecom/atlas-types';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { sync_single_folder } from '@/services/backup/folder-sync-executor';

/**
 * Issue #1073. A JSON-fallback attachment with no bytes used to be recorded the same way whether it
 * was genuinely empty or its content was never captured, and the backup exited 0 either way.
 */

function make_attachment(overrides: Partial<MessageAttachment>): MessageAttachment {
  return {
    attachment_id: 'att-1',
    name: 'Report.docx',
    content_type: 'application/octet-stream',
    size_bytes: 0,
    content: Buffer.alloc(0),
    is_inline: false,
    content_id: '',
    ...overrides,
  };
}

function make_ctx(): TenantContext {
  return {
    tenant_id: 'tenant-1',
    storage: {
      exists: vi.fn().mockResolvedValue(false),
      put: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
    },
    encrypt: (data: Buffer) => data,
    decrypt: (data: Buffer) => data,
    destroy: vi.fn(),
    create_content_hmac: stub_tenant_create_content_hmac,
  } as unknown as TenantContext;
}

/** One message with no MIME, so its attachments go through the JSON-fallback flush. */
function make_connector(attachments: MessageAttachment[]): MailboxConnector {
  const message = {
    message_id: 'msg-1',
    subject: 'Example subject',
    has_attachments: true,
    received_at: '2026-08-17T00:00:00.000Z',
    raw_body: Buffer.from('body-msg-1'),
  } as unknown as MailMessage;
  return {
    fetch_delta: vi.fn().mockResolvedValue({
      messages: [message],
      removed_ids: [],
      delta_link: 'delta-2',
      delta_reset: false,
    }),
    fetch_mime: vi.fn().mockResolvedValue(undefined),
    fetch_attachments: vi.fn().mockResolvedValue(attachments),
  } as unknown as MailboxConnector;
}

async function run(attachments: MessageAttachment[]): ReturnType<typeof sync_single_folder> {
  return sync_single_folder({
    ctx: make_ctx(),
    connector: make_connector(attachments),
    tenant_id: 'tenant-1',
    owner_id: 'john.doe@example.com',
    folder_id: 'inbox',
    folder_index: 0,
    folder_total: 1,
    global_total: 1,
    global_processed_before: 0,
    sync_start: Date.now(),
    progress: {
      mark_active: vi.fn(),
      mark_done: vi.fn(),
      mark_error: vi.fn(),
      update_active: vi.fn(),
      update_total: vi.fn(),
      finish: vi.fn(),
    } as unknown as BackupProgressReporter,
    is_interrupted: () => false,
    is_hard_stopped: () => false,
    operation_control: {},
    previous_manifest_entries: 0,
  });
}

describe('an attachment the backup stores without bytes (issue #1073)', () => {
  it('records a zero-byte attachment as empty and reports nothing', async () => {
    const result = await run([make_attachment({ size_bytes: 0 })]);

    const [att] = result.entries[0]!.attachments!;
    expect(att!.storage_key).toBe('');
    expect(att!.content_missing).toBeUndefined();
    expect(result.message_losses).toEqual([]);
    expect(result.attachments_stored).toBe(1);
  });

  it('marks an attachment the connector could not read and reports it as a loss', async () => {
    const result = await run([
      make_attachment({ name: 'mystery', size_bytes: 500, content_missing: true }),
      make_attachment({ attachment_id: 'att-2', name: 'ok.txt', content: Buffer.from('ok') }),
    ]);

    const [lost, kept] = result.entries[0]!.attachments!;
    expect(lost!.content_missing).toBe(true);
    expect(lost!.size_bytes).toBe(500);
    expect(kept!.content_missing).toBeUndefined();
    expect(result.message_losses).toEqual([
      'message msg-1: attachment "mystery" content not backed up',
    ]);
    expect(result.attachments_stored).toBe(1);
    // No later run could capture more, so the delta link still moves on, as for a MIME loss.
    expect(result.complete).toBe(true);
  });

  it('marks an attachment that arrived without bytes despite a reported size', async () => {
    const result = await run([make_attachment({ attachment_id: '', size_bytes: 4096 })]);

    expect(result.entries[0]!.attachments![0]!.content_missing).toBe(true);
    expect(result.message_losses).toHaveLength(1);
  });
});
