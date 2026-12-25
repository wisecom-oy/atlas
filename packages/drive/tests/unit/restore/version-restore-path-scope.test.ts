/**
 * Issue #1231: `--path` was compared with case, one version row at a time, so a rollback left out
 * the versions recorded under the folder's other spelling and restored an older one.
 */
import { describe, expect, it, vi } from 'vitest';
import { file, march, roll_back, roll_back_in_place } from './version-rollback.fixtures';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SPELLINGS = ['/docs', '/Docs', '/DOCS/', 'docs', '\\Docs'];

describe('rollback of a folder that was renamed only in case (issue #1231)', () => {
  const RENAMED = file(
    'file-1',
    { seen: 2, modified: 1, path: '/docs/Report.docx', content: 'v1' },
    { seen: 5, modified: 4, path: '/Docs/Report.docx', content: 'v2' },
    { seen: 20, modified: 19, path: '/Docs/Report.docx', content: 'v3' },
  );

  it.each(SPELLINGS)('restores the newest version before the cutoff for %s', async (path) => {
    const { uploads, result } = await roll_back_in_place([RENAMED], 10, path);

    expect(uploads).toEqual(['drive-1:/Docs/Report.docx = v2']);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 0, errors: [] });
  });

  it.each(SPELLINGS)('reports a file without an older version for %s', async (path) => {
    const { uploads, result } = await roll_back_in_place(
      [file('new-id', { seen: 20, modified: 19, path: '/Docs/New.docx' })],
      10,
      path,
    );

    expect(uploads).toEqual([]);
    expect(result.errors).toEqual(['/Docs/New.docx: no stored version at or before the cutoff']);
  });
});

describe('rollback of one path that two files had under two spellings (issues #1226, #1231)', () => {
  const OLDER = file(
    'old-id',
    { seen: 2, modified: 1, path: '/docs/Report.docx' },
    { seen: 5, deleted: true, path: '/docs/Report.docx' },
  );
  const NEWER = file('new-id', { seen: 5, modified: 4, path: '/Docs/Report.docx' });

  it.each(SPELLINGS)('writes the file that was there at the cutoff for %s', async (path) => {
    const { uploads, result } = await roll_back_in_place([OLDER, NEWER], 10, path);

    expect(uploads).toEqual(['drive-1:/Docs/Report.docx = new-id']);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
    expect(result.errors).toEqual([expect.stringMatching(/skipped file old-id.*new-id/)]);
  });

  it.each(SPELLINGS)('writes the earlier file for a cutoff before the other, %s', async (path) => {
    const { uploads } = await roll_back_in_place([OLDER, NEWER], 3, path);

    expect(uploads).toEqual(['drive-1:/docs/Report.docx = old-id']);
  });

  it.each(SPELLINGS)('writes a copy of both for %s', async (path_prefix) => {
    const { uploads, result } = await roll_back([OLDER, NEWER], {
      before: new Date(march(10)),
      path_prefix,
    });

    expect(uploads).toEqual([
      'drive-1:/docs/Report (restored 2026-03-01T00-00-00Z).docx = old-id',
      'drive-1:/Docs/Report (restored 2026-03-04T00-00-00Z).docx = new-id',
    ]);
    expect(result).toMatchObject({ files_restored: 2, files_skipped: 0, errors: [] });
  });
});

describe('rollback of a folder that a file had left before the cutoff', () => {
  const MOVED = file(
    'moved-id',
    { seen: 2, modified: 1, path: '/Docs/Report.docx', content: 'v1' },
    { seen: 5, modified: 4, path: '/Archive/Report.docx', content: 'v2' },
  );

  // Not part of #1231. The scope selects rows, not files, so the file comes back in the folder
  // it had left, with the last content it had there.
  it('writes its last version from inside the folder to its old path', async () => {
    const { uploads, result } = await roll_back_in_place([MOVED], 10, '/Docs');

    expect(uploads).toEqual(['drive-1:/Docs/Report.docx = v1']);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 0, errors: [] });
  });

  it('writes its newest version to its new path without a folder', async () => {
    const { uploads } = await roll_back_in_place([MOVED], 10);

    expect(uploads).toEqual(['drive-1:/Archive/Report.docx = v2']);
  });
});
