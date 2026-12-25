/**
 * Issue #617. A file above the stream threshold was decrypted into one buffer before it reached
 * the archive, so a save cost about twice the largest file in memory. It is now streamed into the
 * archive entry, verified first so a bad object is still a per-file skip and never a written entry.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveEntryAbortedError } from '@wisecom/atlas-core/services/shared/save-archive/archive-stream-entry';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { save_drive_snapshot } from '@/save/save-snapshot';
import { LARGE_BYTES, make_save_harness } from './save-harness';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'atlas-drive-save-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function collect(stream: PassThrough): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.on('end', () => resolve(Buffer.concat(chunks)));
  stream.on('error', reject);
  return promise;
}

async function save_to_stream(harness: ReturnType<typeof make_save_harness>) {
  const output = new PassThrough();
  const received = collect(output);
  const result = await save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
    snapshot_id: 'snap-1',
    output,
  });
  return { result, entries: read_zip_entries(await received) };
}

describe.skipIf(platform() === 'win32')('save_drive_snapshot file mode (issue #1144)', () => {
  it('writes an owner-only archive, or the mode the caller asks for', async () => {
    const harness = make_save_harness();
    harness.add('small', 2048);
    const save_with = async (name: string, options: { output_mode?: number }): Promise<number> => {
      const output_path = join(dir, name);
      await save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
        snapshot_id: 'snap-1',
        output_path,
        ...options,
      });
      return statSync(output_path).mode & 0o777;
    };

    expect(await save_with('default.zip', {})).toBe(0o600);
    expect(await save_with('shared.zip', { output_mode: 0o640 })).toBe(0o640);
  });
});

describe('save_drive_snapshot run log (issue #1145)', () => {
  it('counts each saved file and gives its ID at debug level only', async () => {
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.debug).mockClear();
    const harness = make_save_harness();
    harness.add('file-a', 2048);
    harness.add('file-b', 4096);

    await save_to_stream(harness);

    const logged = vi.mocked(logger.info).mock.calls.map((call) => String(call[0]));
    expect(logged).toContain('Saved file 1 of 2 (2.0 KB)');
    expect(logged).toContain('Saved file 2 of 2 (4.0 KB)');
    expect(logged.join('\n')).not.toMatch(/file-a|file-b|Documents/);
    const debugged = vi
      .mocked(logger.debug)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(debugged).toContain('file-a');
    expect(debugged).not.toContain('file-a.bin');
  });
});

describe('save_drive_snapshot with a file above the stream threshold', () => {
  it('writes the large file and a small one byte for byte', async () => {
    const harness = make_save_harness();
    const large = harness.add('large', LARGE_BYTES);
    const small = harness.add('small', 2048);

    const { result, entries } = await save_to_stream(harness);

    expect(result.files_saved).toBe(2);
    expect(result.errors).toEqual([]);
    expect(entries.get('Documents/large.bin')!.equals(large.plaintext)).toBe(true);
    expect(entries.get('Documents/small.bin')!.equals(small.plaintext)).toBe(true);
  });

  it('streams the plaintext into the archive instead of reading it whole first', async () => {
    const harness = make_save_harness();
    harness.add('large', LARGE_BYTES);
    const stalled = new Writable({ highWaterMark: 64 * 1024, write: () => undefined });

    const pending = save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
      snapshot_id: 'snap-1',
      output: stalled,
    });
    pending.catch(() => undefined);
    await delay(300);

    // The read feeding the archive stops where the stalled destination stops taking bytes.
    // Buffering the whole file drained that read completely before anything was written.
    const feeding = harness.reads.at(-1)!;
    expect(feeding.pulled).toBeLessThan(feeding.total / 2);
    stalled.destroy();
    await expect(pending).rejects.toThrow();
  });

  it('skips a large file whose checksum does not match, leaving no entry for it', async () => {
    const harness = make_save_harness();
    const large = harness.add('large', LARGE_BYTES);
    harness.add('small', 2048);
    harness.set_stored('large', harness.encrypt(Buffer.alloc(LARGE_BYTES, 1)));

    const { result, entries } = await save_to_stream(harness);

    expect(result.files_saved).toBe(1);
    expect(result.integrity_failures).toEqual([large.entry.file_id]);
    expect([...entries.keys()]).toEqual(['Documents/small.bin']);
  });

  it('reports a large file that fails GCM authentication and keeps saving the rest', async () => {
    const harness = make_save_harness();
    const large = harness.add('large', LARGE_BYTES);
    harness.add('small', 2048);
    const tampered = harness.encrypt(large.plaintext);
    tampered[tampered.length - 100] ^= 0xff;
    harness.set_stored('large', tampered);

    const { result, entries } = await save_to_stream(harness);

    expect(result.files_saved).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^large\.bin: /);
    expect(result.integrity_failures).toEqual([large.entry.file_id]);
    expect([...entries.keys()]).toEqual(['Documents/small.bin']);
  });

  it('abandons the archive when the object changes between the check and the write', async () => {
    const harness = make_save_harness();
    harness.add('large', LARGE_BYTES);
    harness.override_read('large', 1, harness.encrypt(Buffer.alloc(LARGE_BYTES, 2)));
    const output_path = join(dir, 'export.zip');

    const pending = save_drive_snapshot(harness.deps, 'tenant-test', 'owner-1', {
      snapshot_id: 'snap-1',
      output_path,
    });

    await expect(pending).rejects.toBeInstanceOf(ArchiveEntryAbortedError);
    await expect(pending).rejects.toThrow(/Checksum mismatch for large\.bin/);
    expect(existsSync(output_path)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});
