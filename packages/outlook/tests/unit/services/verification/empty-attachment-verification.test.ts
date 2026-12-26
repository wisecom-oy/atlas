import { outlook_stub_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { VerificationService } from '@/services/verification/verification.service';
import type {
  AttachmentEntry,
  Manifest,
  ManifestRepository,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';

const PLAINTEXT = Buffer.from('message body');
const CHECKSUM = createHash('sha256').update(PLAINTEXT).digest('hex');

function make_attachment(overrides: Partial<AttachmentEntry>): AttachmentEntry {
  return {
    attachment_id: 'att-1',
    name: 'Report.docx',
    content_type: 'application/octet-stream',
    size_bytes: 0,
    storage_key: '',
    checksum: '',
    is_inline: false,
    ...overrides,
  };
}

function make_service(attachments: AttachmentEntry[]): VerificationService {
  const storage = { get: vi.fn().mockResolvedValue(PLAINTEXT) };
  const ctx = {
    tenant_id: 't',
    storage,
    decrypt: (data: Buffer) => data,
    destroy: vi.fn(),
  } as unknown as TenantContext;
  const manifest: Manifest = {
    id: 'm-1',
    tenant_id: 't',
    owner_id: 'mailbox-1',
    snapshot_id: 'snap-1',
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    total_objects: 1,
    total_size_bytes: 0,
    delta_links: {},
    entries: [
      {
        object_id: 'obj-1',
        storage_key: 'data/mailbox/key-1',
        checksum: CHECKSUM,
        size_bytes: PLAINTEXT.length,
        attachments,
      },
    ],
  };
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(manifest),
    list_by_owner: vi.fn().mockResolvedValue([]),
    ...outlook_stub_chain_reads(),
  } as unknown as ManifestRepository;
  const factory = {
    create_readonly: vi.fn().mockResolvedValue(ctx),
  } as unknown as TenantContextFactory;
  return new VerificationService(factory, manifests);
}

describe('Outlook verify reads an attachment without a stored blob by its content state (#1073)', () => {
  it('passes a zero-byte attachment, which has nothing to store', async () => {
    const service = make_service([make_attachment({ size_bytes: 0 })]);

    const result = await service.verify_snapshot_integrity('t', 'snap-1');

    expect(result.unverifiable).toEqual([]);
    expect(result.failed).toEqual([]);
  });

  it('reports an attachment marked content_missing as unverifiable even at size 0', async () => {
    const service = make_service([
      make_attachment({ attachment_id: 'att-lost', size_bytes: 0, content_missing: true }),
    ]);

    const result = await service.verify_snapshot_integrity('t', 'snap-1');

    expect(result.unverifiable).toEqual(['obj-1/att-lost']);
  });

  it('reports an older entry with a size and no key as unverifiable', async () => {
    const service = make_service([make_attachment({ attachment_id: 'att-old', size_bytes: 42 })]);

    const result = await service.verify_snapshot_integrity('t', 'snap-1');

    expect(result.unverifiable).toEqual(['obj-1/att-old']);
  });
});
