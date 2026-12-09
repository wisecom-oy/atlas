import { createCipheriv, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  OneDriveConnector,
  OneDriveDeltaItem,
  OneDriveFileVersion,
  TenantContext,
} from '@wisecom/atlas-types';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { LARGE_FILE_THRESHOLD } from '@/services/backup/large-file-pipeline';
import { sync_file_versions } from '@/services/versioning/version-sync';

const KEY = randomBytes(32);

function make_item(overrides: Partial<OneDriveDeltaItem> = {}): OneDriveDeltaItem {
  return {
    item_id: 'item-1',
    drive_id: 'drive-1',
    file_name: 'file.bin',
    parent_path: '/docs',
    size_bytes: 1234,
    deleted: false,
    kind: 'file',
    ...overrides,
  } as OneDriveDeltaItem;
}

function make_version(size_bytes: number): OneDriveFileVersion {
  return {
    version_id: 'v1',
    size_bytes,
    last_modified_at: '2026-01-01T00:00:00Z',
  } as OneDriveFileVersion;
}

function make_ctx(): TenantContext {
  return {
    tenant_id: 'tenant-1',
    storage: {
      exists: vi.fn().mockResolvedValue(false),
      put: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      copy: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue([]),
      list_stale: vi.fn(async () => []),
      abort_incomplete_uploads: vi.fn().mockResolvedValue(0),
      begin_multipart_upload: vi.fn().mockResolvedValue({
        upload_part: vi.fn().mockResolvedValue('etag'),
        complete: vi.fn().mockResolvedValue({}),
        abort: vi.fn().mockResolvedValue(undefined),
      }),
    },
    encrypt: vi.fn((data: Buffer) => data),
    create_cipher: () => {
      const iv = randomBytes(12);
      return {
        cipher: createCipheriv('aes-256-gcm', KEY, iv, { authTagLength: 16 }),
        iv,
        header: Buffer.alloc(0),
      };
    },
    create_content_hmac: stub_tenant_create_content_hmac,
    destroy: vi.fn(),
  } as unknown as TenantContext;
}

/** A Graph error shaped the way `is_content_gone_error` recognises. */
function graph_status_error(status: number): Error {
  return Object.assign(new Error(`graph ${status}`), { statusCode: status });
}

describe('historical version content storage', () => {
  let ctx: TenantContext;
  const item = make_item();

  beforeEach(() => {
    ctx = make_ctx();
  });

  function make_connector(version: OneDriveFileVersion, overrides = {}): OneDriveConnector {
    return {
      list_file_versions: vi.fn().mockResolvedValue([version]),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download()),
      stream_file_version: vi
        .fn()
        .mockImplementation(
          async () => await Promise.resolve(Readable.from([Buffer.alloc(version.size_bytes, 7)])),
        ),
      ...overrides,
    } as unknown as OneDriveConnector;
  }

  it('buffers a version below the streaming threshold', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD - 1);
    const connector = make_connector(version);

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(connector.download_file_version).toHaveBeenCalledTimes(1);
    expect(connector.stream_file_version).not.toHaveBeenCalled();
    expect(ctx.storage.put).toHaveBeenCalledTimes(1);
    expect(outcome.new_versions_stored).toBe(1);
  });

  it('streams a version at the threshold instead of buffering it', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD);
    const connector = make_connector(version);

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(connector.stream_file_version).toHaveBeenCalledTimes(1);
    expect(connector.download_file_version).not.toHaveBeenCalled();
    // A streamed object is assembled by multipart and promoted by copy; a
    // single `put` of the whole body is exactly what must not happen.
    expect(ctx.storage.put).not.toHaveBeenCalled();
    expect(ctx.storage.begin_multipart_upload).toHaveBeenCalledTimes(1);
    expect(ctx.storage.copy).toHaveBeenCalledTimes(1);
    expect(outcome.new_versions_stored).toBe(1);
  });

  it('fails a buffered version shorter than its listed size, so the run retries it', async () => {
    const version = make_version(4096);
    const connector = make_connector(version, {
      download_file_version: vi.fn().mockResolvedValue(Buffer.alloc(1024, 7)),
    });

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    // The listed size also reaches the connector, which scales its drain timeout with it.
    expect(connector.download_file_version).toHaveBeenCalledWith('drive-1', 'item-1', 'v1', 4096);
    expect(outcome.versions_failed).toBe(1);
    expect(outcome.records).toEqual([]);
    expect(outcome.next_watermark).toBeUndefined();
    expect(ctx.storage.put).not.toHaveBeenCalled();
  });

  it.each([
    ['a transfer of exactly 404 bytes', vi.fn().mockResolvedValue(Buffer.alloc(404, 7))],
    [
      'a 500 whose message mentions 404',
      vi.fn().mockRejectedValue(Object.assign(new Error('Not Found: 404'), { statusCode: 500 })),
    ],
  ])('records %s as failed, never as an expired version (issue #618)', async (_label, download) => {
    const version = make_version(4096);
    const connector = make_connector(version, { download_file_version: download });

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(outcome.versions_failed).toBe(1);
    expect(outcome.versions_unavailable).toBe(0);
    expect(outcome.next_watermark).toBeUndefined();
  });

  it('fails a streamed version that ends before its listed size, without promoting it', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD);
    const connector = make_connector(version, {
      stream_file_version: vi.fn().mockResolvedValue(Readable.from([Buffer.alloc(1024, 7)])),
    });

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(outcome.versions_failed).toBe(1);
    expect(outcome.records).toEqual([]);
    expect(outcome.next_watermark).toBeUndefined();
    expect(ctx.storage.copy).not.toHaveBeenCalled();
  });

  it('records an expired streamed version as unavailable, not failed', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD);
    const connector = make_connector(version, {
      // Expired: the re-read of the list no longer carries it (issue #855).
      list_file_versions: vi.fn().mockResolvedValueOnce([version]).mockResolvedValue([]),
      stream_file_version: vi.fn().mockRejectedValue(graph_status_error(404)),
    });

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(outcome.versions_unavailable).toBe(1);
    expect(outcome.versions_failed).toBe(0);
  });

  it('records a mid-stream Graph failure as failed, so the run retries it', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD);
    async function* dies(): AsyncGenerator<Buffer> {
      yield Buffer.alloc(1024, 7);
      throw graph_status_error(503);
    }
    const connector = make_connector(version, {
      stream_file_version: vi.fn().mockResolvedValue(dies()),
    });

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(outcome.versions_failed).toBe(1);
    // A failed version must not advance the watermark, or the next run skips it.
    expect(outcome.next_watermark).toBeUndefined();
  });

  it('propagates a storage failure instead of recording it as a Graph failure', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD);
    const connector = make_connector(version);
    vi.mocked(ctx.storage.copy as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('bucket refused the copy'),
    );

    await expect(
      sync_file_versions({ connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' }, item, {}),
    ).rejects.toThrow('bucket refused the copy');
  });

  it('deduplicates a streamed version already present, without completing the upload', async () => {
    const version = make_version(LARGE_FILE_THRESHOLD);
    const connector = make_connector(version);
    const handle = {
      upload_part: vi.fn().mockResolvedValue('etag'),
      complete: vi.fn().mockResolvedValue({}),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(ctx.storage.begin_multipart_upload as ReturnType<typeof vi.fn>).mockResolvedValue(
      handle,
    );
    vi.mocked(ctx.storage.exists as ReturnType<typeof vi.fn>).mockResolvedValue(true);

    const outcome = await sync_file_versions(
      { connector, ctx, owner_id: 'owner-1', snapshot_id: 'snap-1' },
      item,
      {},
    );

    expect(outcome.versions_deduplicated).toBe(1);
    expect(handle.abort).toHaveBeenCalledTimes(1);
    expect(handle.complete).not.toHaveBeenCalled();
  });
});
