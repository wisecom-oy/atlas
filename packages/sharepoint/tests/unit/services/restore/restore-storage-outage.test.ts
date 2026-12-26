/**
 * Issue #1225: a storage outage failed every remaining file one by one. It now ends the restore with
 * the storage error, while a damaged object and a Graph failure still fail only their own file.
 */
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  StorageUnavailableError,
  type DriveUploadTarget,
  type LargeFileContent,
  type SharePointManifestEntry,
  type SharePointManifestRepository,
  type SharePointSiteConnector,
  type TenantContext,
} from '@wisecom/atlas-types';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_encrypted_object_store } from '@wisecom/atlas-types/testing/tenant-context/stub-encrypted-object-store';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { SharePointRestoreService } from '@/services/restore/restore.service';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SMALL_BYTES = 2048;
/** Above the 4 MiB stream threshold, so storage is read inside the upload. */
const LARGE_BYTES = 5 * 1024 * 1024;
const SIZES = [
  ['buffered', SMALL_BYTES],
  ['streamed', LARGE_BYTES],
] as const;
const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
const REFUSED = Object.assign(new Error('Access Denied'), {
  name: 'AccessDenied',
  Code: 'AccessDenied',
  $metadata: { httpStatusCode: 403 },
});

const store = stub_encrypted_object_store();

/** What a dropped connection looks like, whether it was to storage or to Graph. */
function dropped_connection(): Error {
  return Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
}

/** Where the second of three files fails: in its storage read or in its Graph upload. */
interface SecondFileFailure {
  readonly read?: () => Error;
  readonly upload?: () => unknown;
}

interface Harness {
  readonly service: SharePointRestoreService;
  /** Files whose upload finished. */
  readonly uploaded: string[];
  /** Storage keys read, in order. */
  readonly reads: string[];
}

/** A restore of three files, the second of `size` bytes. */
function make_harness(size: number, failure: SecondFileFailure): Harness {
  const uploaded: string[] = [];
  const reads: string[] = [];
  const objects = new Map<string, Buffer>();
  const entries = ['first', 'second', 'third'].map((file_id): SharePointManifestEntry => {
    const plaintext = Buffer.alloc(file_id === 'second' ? size : SMALL_BYTES, 7);
    objects.set(`data/${file_id}`, store.encrypt(plaintext));
    return {
      file_id,
      drive_id: 'drive-1',
      file_name: `${file_id}.bin`,
      parent_path: '/Documents',
      size_bytes: plaintext.length,
      change_type: 'updated',
      backup_at: '2026-08-17T00:00:00.000Z',
      storage_key: `data/${file_id}`,
      checksum: createHash('sha256').update(plaintext).digest('hex'),
    } as SharePointManifestEntry;
  });
  const read = async (key: string): Promise<Buffer> => {
    reads.push(key);
    if (key === 'data/second' && failure.read) throw failure.read();
    return objects.get(key)!;
  };
  const ctx = {
    storage: {
      get: read,
      get_stream: async (key: string): Promise<Readable> => store.stream(await read(key)),
    },
    decrypt: store.decrypt,
    create_decipher: store.create_decipher,
    destroy: (): void => undefined,
  } as unknown as TenantContext;

  const upload = async (target: DriveUploadTarget, content: LargeFileContent): Promise<string> => {
    if (!Buffer.isBuffer(content)) {
      for await (const chunk of content.chunks) expect(chunk.length).toBeGreaterThan(0);
    }
    if (target.file_name === 'second.bin' && failure.upload) throw failure.upload();
    uploaded.push(target.file_name);
    return `item-${target.file_name}`;
  };
  const connector = {
    list_document_libraries: async () => [{ drive_id: 'drive-1', drive_name: 'Documents' }],
    create_folder: async () => 'folder-1',
    upload_small_file: upload,
    upload_large_file: upload,
  } as unknown as SharePointSiteConnector;
  const manifests = {
    find_by_snapshot: async () => ({
      snapshot_id: 'snap-1',
      site_id: 'owner-1',
      created_at: new Date('2026-08-17T00:00:00.000Z'),
      entries,
    }),
    list_readable_snapshots_by_site: async () => readable_manifests([]),
    ...drive_chain_reads('sharepoint'),
  } as unknown as SharePointManifestRepository;
  const service = new SharePointRestoreService(
    tenant_factory_for(ctx),
    connector,
    manifests,
    stub_owner_leases().leases,
  );
  return { service, uploaded, reads };
}

function warnings(): string {
  return vi.mocked(logger.warn).mock.calls.map(String).join('\n');
}

beforeEach(() => {
  vi.mocked(logger.warn).mockClear();
});

describe.each(SIZES)('SharePoint restore of a %s file (issue #1225)', (_shape, size) => {
  it.each([
    ['stops answering', UNREACHABLE],
    ['refuses the read', REFUSED],
  ])('ends with the storage error when storage %s', async (_label, failure) => {
    const { service, uploaded, reads } = make_harness(size, { read: () => failure });

    const run = service.restore_sharepoint('tenant-1', 'owner-1', { snapshot_id: 'snap-1' });

    await expect(run).rejects.toBe(failure);
    expect(reads).toEqual(['data/first', 'data/second']);
    expect(uploaded).toEqual(['first.bin']);
    expect(warnings()).toContain('SharePoint restore stopped after 1 file(s) restored');
    expect(warnings()).not.toContain('Microsoft Graph');
  });

  it('ends as unavailable when the storage connection drops', async () => {
    const dropped = dropped_connection();
    const { service } = make_harness(size, { read: () => dropped });

    const run = service.restore_sharepoint('tenant-1', 'owner-1', { snapshot_id: 'snap-1' });

    await expect(run).rejects.toBeInstanceOf(StorageUnavailableError);
    await expect(run).rejects.toMatchObject({ cause: dropped });
  });

  it.each([
    ['a dropped connection', dropped_connection],
    ['a 503', () => graph_error(503, 'serviceNotAvailable')],
    ['a 403', () => graph_error(403, 'accessDenied')],
  ])('fails only this file when its upload meets %s', async (_label, upload) => {
    const { service, uploaded } = make_harness(size, { upload });

    const result = await service.restore_sharepoint('tenant-1', 'owner-1', {
      snapshot_id: 'snap-1',
    });

    expect(uploaded).toEqual(['first.bin', 'third.bin']);
    expect(result.files_restored).toBe(2);
    expect(result.errors).toEqual([expect.stringMatching(/^second\.bin: /)]);
  });

  it('fails only this file when its object is missing', async () => {
    const read = (): Error => Object.assign(new Error('no such key'), { name: 'NoSuchKey' });
    const { service, uploaded } = make_harness(size, { read });

    const result = await service.restore_sharepoint('tenant-1', 'owner-1', {
      snapshot_id: 'snap-1',
    });

    expect(uploaded).toEqual(['first.bin', 'third.bin']);
    expect(result.errors).toEqual([
      expect.stringMatching(/^second\.bin: stored object is missing/),
    ]);
  });

  it('reports Ctrl+C during the read as an interrupt', async () => {
    const controller = new AbortController();
    const read = (): Error => {
      controller.abort(new Error('Run interrupted by Ctrl+C'));
      return dropped_connection();
    };
    const { service } = make_harness(size, { read });

    const result = await service.restore_sharepoint('tenant-1', 'owner-1', {
      snapshot_id: 'snap-1',
      abort_signal: controller.signal,
    });

    expect(result.interrupted).toBe(true);
    expect(result.files_restored).toBe(1);
    expect(result.errors).toEqual([]);
  });
});
