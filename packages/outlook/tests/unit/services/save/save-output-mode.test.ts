import 'reflect-metadata';

import { mkdtemp, rm, stat } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MailboxConnector,
  Manifest,
  ManifestRepository,
  SaveOptions,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { outlook_stub_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { SaveService } from '@/services/save/save.service';

/** Issue #1144: a mail export took its mode from the umask, so other local accounts could read it. */
const OWNER = '11111111-1111-1111-1111-111111111111';
const MIME_BLOB = Buffer.from('Subject: Quarterly Review\r\n\r\nNumbers.', 'utf-8');

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'atlas-outlook-mode-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function snapshot_with_one_message(): Manifest {
  return {
    id: 'manifest-1',
    tenant_id: 'test-tenant',
    owner_id: OWNER,
    snapshot_id: 'snap-1',
    created_at: new Date('2026-03-10T14:30:22Z'),
    total_objects: 1,
    total_size_bytes: MIME_BLOB.length,
    delta_links: {},
    entries: [
      {
        object_id: 'msg-1',
        storage_key: 'data/owner/msg-1',
        checksum: '',
        size_bytes: MIME_BLOB.length,
        subject: 'Quarterly Review',
        folder_id: 'f1',
        payload_format: 'mime',
      },
    ],
  };
}

function build_service(): SaveService {
  const ctx = {
    storage: { get: vi.fn().mockResolvedValue(MIME_BLOB) },
    decrypt: (payload: Buffer) => payload,
    destroy: vi.fn(),
  } as unknown as TenantContext;
  const tenants = {
    create_readonly: vi.fn().mockResolvedValue(ctx),
  } as unknown as TenantContextFactory;
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(snapshot_with_one_message()),
    list_all_manifests: vi.fn().mockResolvedValue([]),
    list_by_owner: vi.fn().mockResolvedValue([snapshot_with_one_message()]),
    ...outlook_stub_chain_reads(),
  } as unknown as ManifestRepository;
  const connector = {
    list_mail_folders: vi
      .fn()
      .mockResolvedValue([{ folder_id: 'f1', display_name: 'Inbox', folder_path: 'Inbox' }]),
  } as unknown as MailboxConnector;
  return new SaveService(tenants, manifests, connector);
}

describe.skipIf(platform() === 'win32')('outlook export file mode (issue #1144)', () => {
  const save_with = async (name: string, options: SaveOptions): Promise<number> => {
    const output_path = join(dir, name);
    await build_service().save_snapshot('test-tenant', 'snap-1', {
      output_path,
      skip_integrity_check: true,
      ...options,
    });
    return (await stat(output_path)).mode & 0o777;
  };

  it('is owner-only by default', async () => {
    expect(await save_with('default.zip', {})).toBe(0o600);
  });

  it('is the mode the caller asks for', async () => {
    expect(await save_with('shared.zip', { output_mode: 0o640 })).toBe(0o640);
  });
});
