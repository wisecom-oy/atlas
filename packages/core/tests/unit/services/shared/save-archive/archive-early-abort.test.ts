import type * as fs from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create_file_archive } from '@/services/shared/save-archive/file-save-zip-writer';

const OPEN_DELAY_MS = 25;

/** Opens every write stream late, so an abort always comes first. */
vi.mock('node:fs', async (load_original) => {
  const original = await load_original<typeof fs>();
  const open_late = (...args: Parameters<typeof original.open>): void => {
    setTimeout(() => original.open(...args), OPEN_DELAY_MS);
  };
  return {
    ...original,
    createWriteStream: (path: fs.PathLike, options: object) =>
      original.createWriteStream(path, { ...options, fs: { ...original, open: open_late } }),
  };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'atlas-zip-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('an archive aborted while its file is being opened', () => {
  it('leaves no temporary file behind (issue #1209)', async () => {
    const { abort, promise } = create_file_archive(join(dir, 'out.zip'));

    await abort();
    // Settles once the file is closed, so an open that finished after the abort has happened too.
    await promise.catch(() => undefined);

    expect(await readdir(dir)).toEqual([]);
  });

  it('settles when the file cannot be opened', async () => {
    const { abort } = create_file_archive(join(dir, 'missing-folder', 'out.zip'));

    await expect(abort()).resolves.toBeUndefined();
  });
});
