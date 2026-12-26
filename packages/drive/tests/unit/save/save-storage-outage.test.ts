import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDestinationError } from '@wisecom/atlas-core/services/shared/save-archive/file-save-zip-writer';
import {
  StorageUnavailableError,
  UnsupportedFormatVersionError,
  type FileSaveResult,
} from '@wisecom/atlas-types';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { save_drive_snapshot } from '@/save/save-snapshot';
import { LARGE_BYTES, make_save_harness, type SaveHarness } from './save-harness';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Issue #1209: a storage failure ends the export; only a damaged object is reported per file. */

const SMALL_BYTES = 2048;
const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);

/** An S3 answer that is an error, as the SDK raises it after its own retries. */
function s3_answer(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

/** What the SDK raises when the connection breaks after the response headers arrived. */
function dropped_connection(): Error {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
}

let directory: string;
let output_path: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'atlas-drive-outage-'));
  output_path = join(directory, 'export.zip');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** A snapshot of three files, the second of `size` bytes. */
function three_files(size: number, workload?: 'onedrive' | 'sharepoint'): SaveHarness {
  const harness = make_save_harness(workload);
  harness.add('first', SMALL_BYTES);
  harness.add('second', size);
  harness.add('third', SMALL_BYTES);
  return harness;
}

function save(harness: SaveHarness): Promise<FileSaveResult> {
  return save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
    snapshot_id: 'snap-1',
    output_path,
  });
}

/** Which read of the second file fails, and after how many chunks. */
const READS = [
  ['a buffered file', SMALL_BYTES, 0, undefined],
  ['the check of a streamed file', LARGE_BYTES, 0, undefined],
  ['the check of a streamed file, mid-stream', LARGE_BYTES, 0, 5],
  ['a streamed file whose zip entry has begun', LARGE_BYTES, 1, undefined],
  ['a streamed file whose zip entry has begun, mid-stream', LARGE_BYTES, 1, 5],
] as const;

describe.each(['onedrive', 'sharepoint'] as const)('%s save when storage fails', (workload) => {
  it.each(READS)(
    'rejects with the storage error on %s and leaves no archive',
    async (_label, size, read_index, served_chunks) => {
      const harness = three_files(size, workload);
      harness.fail_read('second', read_index, UNREACHABLE, served_chunks);

      await expect(save(harness)).rejects.toBe(UNREACHABLE);

      expect(await readdir(directory)).toEqual([]);
      expect(harness.reads.map((read) => read.file_id)).not.toContain('third');
    },
  );
});

describe('save_drive_snapshot when storage fails', () => {
  it.each(READS)('ends as unavailable when the connection drops on %s', async (...read) => {
    const [, size, read_index, served_chunks] = read;
    const harness = three_files(size);
    const dropped = dropped_connection();
    harness.fail_read('second', read_index, dropped, served_chunks);

    const failure = await save(harness).catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect((failure as Error).cause).toBe(dropped);
    expect(await readdir(directory)).toEqual([]);
  });

  it.each([
    ['refuses the read', 'AccessDenied', 403],
    ['answers a server error', 'InternalError', 500],
    ['throttles past the retries', 'SlowDown', 503],
  ])('rejects with the S3 error when storage %s', async (_label, name, status) => {
    for (const [, size, read_index, served_chunks] of READS) {
      const harness = three_files(size);
      const answer = s3_answer(name, status);
      harness.fail_read('second', read_index, answer, served_chunks);

      await expect(save(harness)).rejects.toBe(answer);
    }
    expect(await readdir(directory)).toEqual([]);
  });

  it('keeps the archive an earlier save left at the output path', async () => {
    await writeFile(output_path, 'earlier archive');
    const harness = three_files(LARGE_BYTES);
    harness.fail_read('second', 1, UNREACHABLE, 5);

    await expect(save(harness)).rejects.toBe(UNREACHABLE);

    expect(await readdir(directory)).toEqual(['export.zip']);
    expect(await readFile(output_path, 'utf8')).toBe('earlier archive');
  });

  it('destroys the stream of a caller who streams the archive', async () => {
    const harness = three_files(SMALL_BYTES);
    harness.fail_read('second', 0, UNREACHABLE);
    const output = new PassThrough();
    output.on('error', () => undefined);
    output.resume();

    await expect(
      save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
        snapshot_id: 'snap-1',
        output,
      }),
    ).rejects.toBe(UNREACHABLE);

    expect(output.destroyed).toBe(true);
  });

  it('does not take a consumer that disconnects for a storage outage', async () => {
    const harness = three_files(LARGE_BYTES);
    const disconnected = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    let written = 0;
    const output = new Writable({
      highWaterMark: 1024,
      write: (chunk: Buffer, _encoding, done) => {
        written += chunk.length;
        setImmediate(done, written > 1024 * 1024 ? disconnected : null);
      },
    });

    await expect(
      save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
        snapshot_id: 'snap-1',
        output,
      }),
    ).rejects.toBeInstanceOf(ArchiveDestinationError);
  });
});

/** Damages the second file's object in one way. */
type Damage = (harness: SaveHarness, size: number) => void;

const DAMAGE: ReadonlyArray<readonly [string, Damage]> = [
  ['is missing', (harness): void => harness.remove_stored('second')],
  [
    'fails AES-GCM authentication',
    (harness, size): void => {
      const tampered = harness.encrypt(Buffer.alloc(size, 1));
      tampered[tampered.length - 1] ^= 0xff;
      harness.set_stored('second', tampered);
    },
  ],
  [
    'does not match its recorded checksum',
    (harness, size): void => harness.set_stored('second', harness.encrypt(Buffer.alloc(size, 1))),
  ],
  ['is cut short', (harness): void => harness.set_stored('second', Buffer.alloc(10))],
  ['is empty', (harness): void => harness.set_stored('second', Buffer.alloc(0))],
  [
    'does not match the checksum S3 holds for it',
    (harness): void =>
      harness.fail_read(
        'second',
        0,
        new Error(
          'Checksum mismatch: expected "AAAAAA==" but received "ULDqsQ==" in response header "x-amz-checksum-crc32".',
        ),
        0,
      ),
  ],
  [
    'was written by a newer Atlas',
    (harness): void =>
      harness.fail_decryption('second', new UnsupportedFormatVersionError('version 2')),
  ],
];

describe.each([
  ['buffered', SMALL_BYTES],
  ['streamed', LARGE_BYTES],
])('save_drive_snapshot with one damaged %s object', (_path, size) => {
  it.each(DAMAGE)('reports a file whose object %s and saves the rest', async (_label, damage) => {
    const harness = three_files(size);
    damage(harness, size);

    const result = await save(harness);

    expect(result.files_saved).toBe(2);
    expect(result.files_skipped).toBe(1);
    expect(result.integrity_failures).toEqual(['second']);
    expect([...read_zip_entries(await readFile(output_path)).keys()]).toEqual([
      'Documents/first.bin',
      'Documents/third.bin',
    ]);
  });
});
