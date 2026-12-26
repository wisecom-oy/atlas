import { chmodSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  add_file_to_archive,
  create_file_archive,
  finalize_file_archive,
} from '@/services/shared/save-archive/file-save-zip-writer';

let dir: string;
let output_path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'atlas-export-mode-'));
  output_path = join(dir, 'out.zip');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function mode_of(path: string): number {
  return statSync(path).mode & 0o777;
}

/** Writes and publishes one archive, and returns the mode its staging file had before that. */
async function publish_archive(file_mode?: number): Promise<number> {
  const file_archive = create_file_archive(output_path, { file_mode });
  await add_file_to_archive(file_archive, '/', 'report.txt', Buffer.from('hello'));
  await finalize_file_archive(file_archive.archive);
  await file_archive.promise;
  const staging = readdirSync(dir).find((name) => name.startsWith('out.zip.part-'));
  const staging_mode = mode_of(join(dir, staging ?? ''));
  await file_archive.publish();
  return staging_mode;
}

// Windows has no POSIX mode bits: the directory's ACL decides who reads the file.
describe.skipIf(platform() === 'win32')('export file mode (issue #1144)', () => {
  it('is owner-only while staged and after publishing, whatever the umask allows', async () => {
    expect(await publish_archive()).toBe(0o600);

    expect(mode_of(output_path)).toBe(0o600);
  });

  it('does not take over the wider mode of a file it replaces', async () => {
    writeFileSync(output_path, 'an older export');
    chmodSync(output_path, 0o664);

    await publish_archive();

    expect(mode_of(output_path)).toBe(0o600);
  });

  it('publishes with the mode the caller asked for, and stays owner-only until then', async () => {
    // Group write is what a umask of 022 would strip from a mode passed at creation.
    expect(await publish_archive(0o660)).toBe(0o600);

    expect(mode_of(output_path)).toBe(0o660);
  });
});
