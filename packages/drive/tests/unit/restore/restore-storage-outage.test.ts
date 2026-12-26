import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  StorageUnavailableError,
  UploadCommitUnknownError,
  type DriveVersionRestoreOptions,
  type DriveVersionRestoreResult,
  type TenantContext,
  type TenantContextFactory,
} from '@wisecom/atlas-types';
import { readable_indexes } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_encrypted_object_store } from '@wisecom/atlas-types/testing/tenant-context/stub-encrypted-object-store';
import type {
  DriveFileVersionIndexView,
  DriveFileVersionRecord,
  DriveWorkload,
} from '@/drive-ports';
import { read_restore_content } from '@/restore/restore-content-read';
import { LARGE_UPLOAD_CHUNK, upload_content_to_session } from '@/restore/upload-session';
import { restore_drive_version } from '@/restore/version-restore';
import {
  connection_reset,
  stub_upload_host,
  type RecordedRequest,
} from './upload-session-host.fixtures';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/**
 * Issue #1225: a storage failure ends a version restore, and only a damaged object or a Graph
 * failure is recorded for its own file. The real reader and the real upload session run here, so a
 * streamed file meets storage and Graph errors in the same call.
 */

const UPLOAD_URL = 'https://graph.test/upload/session-1';
const SMALL_BYTES = 2048;
/** Two upload chunks, so storage can fail after Graph accepted the first one. */
const LARGE_BYTES = LARGE_UPLOAD_CHUNK + 1024 * 1024;
const STORAGE_CHUNK = 1024 * 1024;
const FILE_IDS = ['first', 'second', 'third'];

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);

/** What the SDK raises when the connection breaks after the response headers arrived. */
function dropped_connection(): Error {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
}

/** An S3 answer that is an error, as the SDK raises it after its own retries. */
function s3_answer(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

const store = stub_encrypted_object_store();
const contents = new Map<number, { stored: Buffer; checksum: string }>();

/** One encrypted object per size, made once: the large one is 11 MiB. */
function stored_content(size: number): { stored: Buffer; checksum: string } {
  let content = contents.get(size);
  if (!content) {
    const plaintext = Buffer.alloc(size, 7);
    const checksum = createHash('sha256').update(plaintext).digest('hex');
    content = { stored: store.encrypt(plaintext), checksum };
    contents.set(size, content);
  }
  return content;
}

/** Serves an object, then fails after `served_chunks`. */
function breaking_stream(stored: Buffer, served_chunks: number, failure: () => Error): Readable {
  return Readable.from(
    (function* serve(): Generator<Buffer> {
      for (let index = 0; index < served_chunks; index++) {
        yield stored.subarray(index * STORAGE_CHUNK, (index + 1) * STORAGE_CHUNK);
      }
      throw failure();
    })(),
  );
}

/** How the read of the second file fails; without `served_chunks` before any byte arrives. */
interface ReadFailure {
  readonly failure: () => Error;
  readonly served_chunks?: number | undefined;
}

interface Harness {
  readonly reads: string[];
  readonly uploaded: string[];
  readonly requests: RecordedRequest[];
  readonly run: (
    options?: Partial<DriveVersionRestoreOptions>,
  ) => Promise<DriveVersionRestoreResult>;
  /** Makes the uploads of the second file fail in Graph. */
  readonly fail_upload: (failure: () => Error) => void;
}

/** A rollback of three files, the second of `size` bytes, over a scripted storage and upload host. */
function make_harness(
  size: number,
  read_failure?: ReadFailure,
  workload: DriveWorkload = 'onedrive',
): Harness {
  const size_of = (key: string): number => (key.endsWith('second') ? size : SMALL_BYTES);
  const reads: string[] = [];
  const uploaded: string[] = [];
  let upload_failure: (() => Error) | undefined;
  const requests = stub_upload_host([]);

  const check_read = (key: string): void => {
    reads.push(key);
    if (!key.endsWith('second') || !read_failure) return;
    if (read_failure.served_chunks === undefined) throw read_failure.failure();
  };
  const ctx = {
    storage: {
      get: async (key: string): Promise<Buffer> => {
        check_read(key);
        return stored_content(size_of(key)).stored;
      },
      get_stream: async (key: string): Promise<Readable> => {
        check_read(key);
        const { stored } = stored_content(size_of(key));
        if (read_failure?.served_chunks === undefined) return store.stream(stored, STORAGE_CHUNK);
        return breaking_stream(stored, read_failure.served_chunks, read_failure.failure);
      },
    },
    decrypt: store.decrypt,
    create_decipher: store.create_decipher,
    destroy: (): void => undefined,
  } as unknown as TenantContext;

  const finish_upload = (file_name: string): string => {
    if (file_name.startsWith('second') && upload_failure) throw upload_failure();
    uploaded.push(file_name);
    return `item-${file_name}`;
  };
  const indexes = FILE_IDS.map((file_id): DriveFileVersionIndexView => {
    const record = {
      snapshot_id: 'snap-1',
      backup_at: '2026-03-01T00:00:00.000Z',
      drive_id: 'drive-1',
      file_name: `${file_id}.bin`,
      parent_path: '/Documents',
      size_bytes: size_of(file_id),
      storage_key: `data/${file_id}`,
      checksum: stored_content(size_of(file_id)).checksum,
      change_type: 'updated',
      last_modified_at: '2026-03-01T00:00:00.000Z',
      version_id: '1.0',
    } as DriveFileVersionRecord;
    return { file_id, versions: [record] };
  });

  return {
    reads,
    uploaded,
    requests,
    fail_upload: (failure): void => {
      upload_failure = failure;
    },
    run: (options = {}) =>
      restore_drive_version(
        {
          workload,
          tenant_factory: { create_readonly: async () => ctx } as unknown as TenantContextFactory,
          leases: stub_owner_leases().leases,
          connector: {
            upload_small_file: async (target) => finish_upload(target.file_name),
            upload_large_file: async (target, content) => {
              await upload_content_to_session(UPLOAD_URL, content, target.file_name);
              return finish_upload(target.file_name);
            },
          },
          list_indexes: async () => readable_indexes(indexes),
          download_blob: read_restore_content,
          ensure_folder_path: async () => 'folder-1',
        },
        'tenant-1',
        'owner-1',
        { before: new Date('2026-03-10T00:00:00Z'), placement: 'in-place', ...options },
      ),
  };
}

/** Which read of the second file fails, and after how many MiB. */
const READS = [
  ['a buffered file', SMALL_BYTES, undefined],
  ['a streamed file', LARGE_BYTES, undefined],
  ['a streamed file whose upload has begun', LARGE_BYTES, 11],
] as const;

function warnings(): string {
  return vi.mocked(logger.warn).mock.calls.map(String).join('\n');
}

beforeEach(() => {
  vi.mocked(logger.warn).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['onedrive', 'OneDrive'],
  ['sharepoint', 'SharePoint'],
] as const)('%s version restore when storage fails', (workload, label) => {
  it.each(READS)('rejects with the storage error on %s', async (_label, size, served_chunks) => {
    const harness = make_harness(size, { failure: () => UNREACHABLE, served_chunks }, workload);

    await expect(harness.run()).rejects.toBe(UNREACHABLE);

    expect(harness.reads).toEqual(['data/first', 'data/second']);
    expect(harness.uploaded).toEqual(['first.bin']);
    expect(warnings()).toContain(`${label} restore stopped after 1 file(s) restored`);
    expect(warnings()).not.toContain('Microsoft Graph');
  });
});

describe('restore_drive_version when storage fails', () => {
  it('abandons the upload session of the file the failure cut short', async () => {
    const harness = make_harness(LARGE_BYTES, { failure: () => UNREACHABLE, served_chunks: 11 });

    await expect(harness.run()).rejects.toBe(UNREACHABLE);

    // The first chunk went out once and was not repeated; the committing one never did.
    expect(harness.requests.map(({ method, range }) => [method, range])).toEqual([
      ['PUT', `bytes 0-${LARGE_UPLOAD_CHUNK - 1}/${LARGE_BYTES}`],
      ['DELETE', undefined],
    ]);
  });

  it.each(READS)('ends as unavailable when the connection drops on %s', async (...read) => {
    const [, size, served_chunks] = read;
    const dropped = dropped_connection();
    const harness = make_harness(size, { failure: () => dropped, served_chunks });

    const failure = await harness.run().catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect((failure as Error).cause).toBe(dropped);
  });

  it.each([
    ['refuses the read', 'AccessDenied', 403],
    ['answers a server error', 'InternalError', 500],
    ['throttles past the retries', 'SlowDown', 503],
  ])('rejects with the S3 error when storage %s', async (_label, name, status) => {
    for (const [, size, served_chunks] of READS) {
      const answer = s3_answer(name, status);
      const harness = make_harness(size, { failure: () => answer, served_chunks });

      await expect(harness.run()).rejects.toBe(answer);
    }
  });

  it.each(READS)('reports Ctrl+C during the read of %s as an interrupt', async (...read) => {
    const [, size, served_chunks] = read;
    const controller = new AbortController();
    const failure = (): Error => {
      controller.abort(new Error('Run interrupted by Ctrl+C'));
      return dropped_connection();
    };
    const harness = make_harness(size, { failure, served_chunks });

    const result = await harness.run({ abort_signal: controller.signal });

    expect(result.interrupted).toBe(true);
    expect(result.files_restored).toBe(1);
    expect(result.errors).toEqual([]);
  });
});

describe('restore_drive_version when the object or Graph fails', () => {
  it.each([
    ['buffered', SMALL_BYTES],
    ['streamed', LARGE_BYTES],
  ])('fails only the file whose %s object is missing', async (_label, size) => {
    const harness = make_harness(size, {
      failure: () => Object.assign(s3_answer('NoSuchKey', 404)),
    });

    const result = await harness.run();

    expect(result.files_restored).toBe(2);
    expect(result.errors).toEqual(['/Documents/second.bin: stored object is missing']);
  });

  it.each(READS)('fails only a file S3 holds another checksum for: %s', async (...read) => {
    const [, size, served_chunks] = read;
    const mismatch = new Error(
      'Checksum mismatch: expected "AAAAAA==" but received "ULDqsQ==" in response header "x-amz-checksum-crc32".',
    );
    const harness = make_harness(size, { failure: () => mismatch, served_chunks });

    const result = await harness.run();

    expect(result.files_restored).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/second\.bin: stored object does not match the checksum/);
  });

  it.each([
    ['a dropped connection', connection_reset],
    ['a bare ECONNRESET', dropped_connection],
    [
      'an unknown commit',
      () => new UploadCommitUnknownError({ range: 'bytes 0-1/2', item: 'file' }, 'x'),
    ],
    ['a 403', () => Object.assign(new Error('denied'), { statusCode: 403, code: 'accessDenied' })],
  ])('fails only the file whose upload met %s', async (_label, failure) => {
    for (const size of [SMALL_BYTES, LARGE_BYTES]) {
      const harness = make_harness(size);
      harness.fail_upload(failure);

      const result = await harness.run();

      expect(result.files_restored).toBe(2);
      expect(result.files_skipped).toBe(1);
    }
  });
});
