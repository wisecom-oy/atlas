import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type {
  OneDriveConnector,
  OneDriveDeltaItem,
  StorageObjectLockPolicy,
  TenantContext,
} from '@wisecom/atlas-types';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';

const chunk_mocks = vi.hoisted(() => ({ fetch_file_chunks: vi.fn() }));
vi.mock('@/adapters/graph-onedrive-chunk-downloader', () => ({
  ONEDRIVE_CHUNK_DOWNLOADER: chunk_mocks,
}));

const { cleanup_stale_staging, process_large_file } =
  await import('@/services/backup/large-file-pipeline');

const KEY = randomBytes(32);
const OWNER = 'owner-1';
// The chunk source is mocked, so the item's reported size is whatever the mock yields: the
// pipeline now fails an item whose chunks do not add up to it (issue #338).
const ITEM_BYTES = 1024;

interface Recorded {
  readonly ctx: TenantContext;
  readonly ops: string[];
  readonly copy_args: Array<{ from: string; to: string; policy: unknown }>;
}

function make_ctx(options: { exists?: boolean; list?: string[] } = {}): Recorded {
  const ops: string[] = [];
  const copy_args: Array<{ from: string; to: string; policy: unknown }> = [];

  const ctx = {
    tenant_id: 'tenant-1',
    storage: {
      begin_multipart_upload: vi.fn(async (key: string) => {
        ops.push(`begin:${key}`);
        return {
          upload_part: vi.fn(async () => 'etag'),
          complete: vi.fn(async () => {
            ops.push('complete');
            return {};
          }),
          abort: vi.fn(async () => {
            ops.push('abort');
          }),
        };
      }),
      exists: vi.fn(async () => options.exists === true),
      copy: vi.fn(async (from: string, to: string, _meta: unknown, policy: unknown) => {
        ops.push('copy');
        copy_args.push({ from, to, policy });
      }),
      delete: vi.fn(async (key: string) => {
        ops.push(`delete:${key}`);
      }),
      list: vi.fn(async () => options.list ?? []),
      list_stale: vi.fn(async (_prefix: string, older_than: Date) =>
        older_than <= new Date() ? (options.list ?? []) : [],
      ),
      abort_incomplete_uploads: vi.fn(async () => 0),
    },
    create_cipher: () => {
      const iv = randomBytes(12);
      return {
        cipher: createCipheriv('aes-256-gcm', KEY, iv, { authTagLength: 16 }),
        iv,
        header: Buffer.alloc(0),
      };
    },
    create_content_hmac: stub_tenant_create_content_hmac,
  } as unknown as TenantContext;

  return { ctx, ops, copy_args };
}

function make_item(overrides: Partial<OneDriveDeltaItem> = {}): OneDriveDeltaItem {
  return {
    item_id: 'item-1',
    drive_id: 'drive-1',
    kind: 'file',
    file_name: 'movie.mp4',
    parent_path: '/Videos',
    size_bytes: ITEM_BYTES,
    deleted: false,
    ...overrides,
  } as OneDriveDeltaItem;
}

function make_connector(url?: string): OneDriveConnector {
  return {
    resolve_download_url: vi.fn().mockResolvedValue(url),
  } as unknown as OneDriveConnector;
}

beforeEach(() => {
  vi.clearAllMocks();
  chunk_mocks.fetch_file_chunks.mockImplementation(async function* () {
    yield Buffer.alloc(ITEM_BYTES, 7);
  });
});

describe('process_large_file', () => {
  it.each([{ exists: false }, { exists: true }])(
    'logs a large file by size, not by name or ID (issue #1145, already stored: $exists)',
    async (options) => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});

      await process_large_file(
        make_connector('https://cdn.example/abc'),
        make_item(),
        OWNER,
        make_ctx(options).ctx,
      );

      const logged = info.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('Streaming a large file');
      expect(logged).toContain(options.exists ? 'already stored' : 'Stored a large file');
      expect(logged).not.toMatch(/movie|item-1/);
      info.mockRestore();
    },
  );

  // Issue #718: the URL in the delta listing may be an hour old by the time this file is reached.
  it('resolves a fresh URL even when the delta item carries one', async () => {
    const recorded = make_ctx();
    const connector = make_connector('https://cdn.example/fresh');

    await process_large_file(
      connector,
      make_item({ download_url: 'https://cdn.example/from-delta' }),
      OWNER,
      recorded.ctx,
    );

    expect(connector.resolve_download_url).toHaveBeenCalledTimes(1);
    expect(chunk_mocks.fetch_file_chunks).toHaveBeenCalledWith(
      'https://cdn.example/fresh',
      ITEM_BYTES,
      'item-1',
      undefined,
      0,
    );
  });

  it('throws before starting an upload when the URL cannot be resolved', async () => {
    const recorded = make_ctx();

    await expect(
      process_large_file(make_connector(undefined), make_item(), OWNER, recorded.ctx),
    ).rejects.toThrow(/Could not resolve download URL for large file item-1/);

    // A begun multipart upload with no bytes is an orphan that accrues cost.
    expect(recorded.ops).toEqual([]);
  });

  it('stores under a keyed content name, not the plaintext hash', async () => {
    const recorded = make_ctx();

    const result = await process_large_file(
      make_connector('https://cdn.example/abc'),
      make_item(),
      OWNER,
      recorded.ctx,
    );

    expect(result.stored).toBe(true);
    expect(result.deduplicated).toBe(false);
    expect(result.storage_key).toMatch(/\/[0-9a-f]{64}$/);
    expect(result.storage_key).not.toContain(result.checksum);
    expect(recorded.copy_args[0]?.to).toBe(result.storage_key);
  });

  it('aborts instead of completing when the content is already stored', async () => {
    const recorded = make_ctx({ exists: true });

    const result = await process_large_file(
      make_connector('https://cdn.example/abc'),
      make_item(),
      OWNER,
      recorded.ctx,
    );

    expect(result).toMatchObject({ stored: false, deduplicated: true });
    expect(recorded.ops).toContain('abort');
    expect(recorded.ops).not.toContain('complete');
    expect(recorded.ops).not.toContain('copy');
  });

  it('passes the Object Lock policy through to the canonical copy', async () => {
    const recorded = make_ctx();
    const policy: StorageObjectLockPolicy = {
      mode: 'COMPLIANCE',
      retain_until: '2030-01-01T00:00:00.000Z',
    };

    await process_large_file(
      make_connector('https://cdn.example/abc'),
      make_item(),
      OWNER,
      recorded.ctx,
      policy,
    );

    // A retained object that is copied without its policy is unprotected data
    // reported as protected.
    expect(recorded.copy_args[0]?.policy).toBe(policy);
  });

  it('stages under the owner prefix, keeping the canonical key out of the way', async () => {
    const recorded = make_ctx();

    await process_large_file(
      make_connector('https://cdn.example/abc'),
      make_item(),
      OWNER,
      recorded.ctx,
    );

    const begin = recorded.ops.find((op) => op.startsWith('begin:'))!;
    expect(begin).toContain('staging');
    expect(begin).toContain('item-1');
    expect(recorded.copy_args[0]?.from).toBe(begin.slice('begin:'.length));
  });

  // Issue #338: the checksum is taken over whatever arrived, so a transfer that ended early or
  // restarted mid-stream produces a validly encrypted object with a matching checksum. The
  // reported item size is the only expectation that can catch it.
  it('fails an item whose chunks ended before its reported size, promoting nothing', async () => {
    const recorded = make_ctx();
    chunk_mocks.fetch_file_chunks.mockImplementation(async function* () {
      yield Buffer.alloc(ITEM_BYTES / 2, 7);
    });

    await expect(
      process_large_file(
        make_connector('https://cdn.example/abc'),
        make_item(),
        OWNER,
        recorded.ctx,
      ),
    ).rejects.toThrow(/produced 512 bytes, expected 1024/);
    expect(recorded.ops).not.toContain('complete');
    expect(recorded.ops).not.toContain('copy');
  });

  it('fails an item whose chunks overran its reported size, promoting nothing', async () => {
    const recorded = make_ctx();
    chunk_mocks.fetch_file_chunks.mockImplementation(async function* () {
      yield Buffer.alloc(ITEM_BYTES / 2, 7);
      yield Buffer.alloc(ITEM_BYTES, 7);
    });

    await expect(
      process_large_file(
        make_connector('https://cdn.example/abc'),
        make_item(),
        OWNER,
        recorded.ctx,
      ),
    ).rejects.toThrow(/produced 1536 bytes, expected 1024/);
    expect(recorded.ops).not.toContain('copy');
  });
});

describe('cleanup_stale_staging', () => {
  it('deletes every leftover staging object', async () => {
    const recorded = make_ctx({ list: ['staging/o/a-1', 'staging/o/b-2'] });

    await cleanup_stale_staging(recorded.ctx, OWNER);

    expect(recorded.ops).toContain('delete:staging/o/a-1');
    expect(recorded.ops).toContain('delete:staging/o/b-2');
  });

  it('keeps going when one delete fails', async () => {
    const recorded = make_ctx({ list: ['staging/o/a-1', 'staging/o/b-2'] });
    vi.mocked(recorded.ctx.storage.delete as ReturnType<typeof vi.fn>).mockImplementation(
      async (key: string) => {
        if (key.endsWith('a-1')) throw new Error('locked');
      },
    );

    await expect(cleanup_stale_staging(recorded.ctx, OWNER)).resolves.toBeUndefined();
    expect(recorded.ctx.storage.delete).toHaveBeenCalledTimes(2);
  });

  it('aborts incomplete uploads under the staging prefix', async () => {
    const recorded = make_ctx();
    vi.mocked(
      recorded.ctx.storage.abort_incomplete_uploads as ReturnType<typeof vi.fn>,
    ).mockResolvedValue(3);

    await cleanup_stale_staging(recorded.ctx, OWNER);

    const [prefix, cutoff] = vi.mocked(recorded.ctx.storage.abort_incomplete_uploads).mock
      .calls[0]!;
    expect(prefix).toContain('staging');
    expect(prefix).toContain(OWNER);
    // Without a cutoff in the past the sweep is the unfiltered one issue #345 is about: it would
    // abort whatever a concurrent run of the same owner is streaming into.
    expect(Date.now() - cutoff.getTime()).toBeGreaterThan(23 * 60 * 60 * 1000);
  });

  it('does nothing to delete when no staging objects are left', async () => {
    const recorded = make_ctx({ list: [] });

    await cleanup_stale_staging(recorded.ctx, OWNER);

    expect(recorded.ctx.storage.delete).not.toHaveBeenCalled();
  });
});
