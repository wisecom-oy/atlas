import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { restore_entry_attachments } from '@/services/restore/restore-attachment-writer';
import { read_entry_attachments } from '@/services/restore/stored-attachment-read';
import type { TenantContext } from '@wisecom/atlas-types';
import type { RestoreConnector } from '@wisecom/atlas-types';
import type { AttachmentEntry } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { stub_tenant_create_decipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-decipher';

/** What the stubbed storage decrypts to, and the digest restore now checks it against (#340). */
const STORED_CONTENT = 'content';
const STORED_CHECKSUM = createHash('sha256').update(STORED_CONTENT).digest('hex');

function make_ctx(): TenantContext {
  return {
    tenant_id: 'test-tenant',
    storage: {
      put: vi.fn(),
      get: vi.fn().mockResolvedValue(Buffer.from('Econtent')),
      delete: vi.fn(),
      delete_version: vi.fn(),
      exists: vi.fn(),
      list_stale: vi.fn(async () => []),
      list: vi.fn(),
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
    decrypt: vi.fn((data: Buffer) => data.subarray(1)),
    create_cipher: stub_tenant_create_cipher,
    create_content_hmac: stub_tenant_create_content_hmac,
    create_decipher: stub_tenant_create_decipher,
    destroy: vi.fn(),
  };
}

function make_restore_connector(): RestoreConnector {
  return {
    create_mail_folder: vi.fn(),
    find_child_mail_folder: vi.fn().mockResolvedValue(undefined),
    find_well_known_folder_role: vi.fn().mockResolvedValue(undefined),
    create_message: vi.fn(),
    add_attachment: vi.fn(),
    create_upload_session: vi.fn(),
    upload_attachment_chunk: vi.fn(),
  };
}

function make_attachment(overrides: Partial<AttachmentEntry> = {}): AttachmentEntry {
  return {
    attachment_id: 'att-1',
    name: 'report.pdf',
    content_type: 'application/pdf',
    size_bytes: 1024,
    storage_key: 'attachments/user/sha256hash',
    checksum: STORED_CHECKSUM,
    is_inline: false,
    ...overrides,
  };
}

describe('restore_entry_attachments', () => {
  let ctx: TenantContext;
  let connector: RestoreConnector;

  beforeEach(() => {
    ctx = make_ctx();
    connector = make_restore_connector();
  });

  it('restores a small attachment', async () => {
    const att = make_attachment();
    const result = await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'new-msg-1',
      await read_entry_attachments(ctx, [att]),
    );

    expect(result.restored).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.errors).toHaveLength(0);
    expect(ctx.storage.get).toHaveBeenCalledWith('attachments/user/sha256hash');
    expect(ctx.decrypt).toHaveBeenCalled();
    expect(connector.add_attachment).toHaveBeenCalledWith(
      { tenant_id: 'tenant', mailbox_id: 'user@test.com' },
      'new-msg-1',
      expect.objectContaining({ name: 'report.pdf', content_type: 'application/pdf' }),
    );
  });

  it('skips an attachment with a size and no storage_key, naming the content as not captured', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const att = make_attachment({ storage_key: '', checksum: '' });
    const result = await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'new-msg-1',
      await read_entry_attachments(ctx, [att]),
    );

    expect(result.restored).toBe(0);
    expect(result.skipped).toBe(1);
    expect(ctx.storage.get).not.toHaveBeenCalled();
    expect(connector.add_attachment).not.toHaveBeenCalled();
    const warned = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(warned).toContain('not captured by the backup');
    expect(warned).not.toContain('too large');
    // Issue #1145: a run log carries no attachment names.
    expect(warned).not.toContain('report.pdf');
    warn.mockRestore();
  });

  it('restores a zero-byte attachment with no bytes instead of skipping it (#1073)', async () => {
    const att = make_attachment({ storage_key: '', checksum: '', size_bytes: 0 });
    const result = await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'new-msg-1',
      await read_entry_attachments(ctx, [att]),
    );

    expect(result.restored).toBe(1);
    expect(result.skipped).toBe(0);
    expect(ctx.storage.get).not.toHaveBeenCalled();
    expect(connector.add_attachment).toHaveBeenCalledWith(
      { tenant_id: 'tenant', mailbox_id: 'user@test.com' },
      'new-msg-1',
      expect.objectContaining({ name: 'report.pdf', content: Buffer.alloc(0) }),
    );
  });

  it('skips a zero-size attachment marked content_missing (#1073)', async () => {
    const att = make_attachment({
      storage_key: '',
      checksum: '',
      size_bytes: 0,
      content_missing: true,
    });
    const result = await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'new-msg-1',
      await read_entry_attachments(ctx, [att]),
    );

    expect(result.restored).toBe(0);
    expect(result.skipped).toBe(1);
    expect(connector.add_attachment).not.toHaveBeenCalled();
  });

  it('collects errors without aborting', async () => {
    (connector.add_attachment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('upload failed'),
    );

    const result = await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'new-msg-1',
      await read_entry_attachments(ctx, [
        make_attachment(),
        make_attachment({ attachment_id: 'att-2', name: 'photo.jpg' }),
      ]),
    );

    expect(result.restored).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('report.pdf');
  });

  it('passes content_id through to AttachmentUpload', async () => {
    const att = make_attachment({
      is_inline: true,
      content_id: 'image001.png@01DA3B2F.5A7E8990',
    });

    await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'msg-1',
      await read_entry_attachments(ctx, [att]),
    );

    expect(connector.add_attachment).toHaveBeenCalledWith(
      { tenant_id: 'tenant', mailbox_id: 'user@test.com' },
      'msg-1',
      expect.objectContaining({ content_id: 'image001.png@01DA3B2F.5A7E8990' }),
    );
  });

  it('handles multiple attachments', async () => {
    const atts = [
      make_attachment({ attachment_id: 'a1', name: 'file1.pdf' }),
      make_attachment({ attachment_id: 'a2', name: 'file2.docx' }),
    ];

    const result = await restore_entry_attachments(
      {
        restore_connector: connector,
        tenant_id: 'tenant',
        target_mailbox: 'user@test.com',
      },
      'msg-1',
      await read_entry_attachments(ctx, atts),
    );

    expect(result.restored).toBe(2);
    expect(connector.add_attachment).toHaveBeenCalledTimes(2);
  });
});
