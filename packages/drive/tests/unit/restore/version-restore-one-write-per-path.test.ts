/**
 * Issue #1226: a file deleted and another created at its path have two file IDs in the version
 * index, and a bulk rollback uploaded both to the one path, in index order.
 */
import { describe, expect, it, vi } from 'vitest';
import type { DriveFileVersionIndexView } from '@/drive-ports';
import { file, march, roll_back, roll_back_in_place } from './version-rollback.fixtures';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const REPORT = 'drive-1:/Plans/Report.docx';

describe('in-place rollback of a path that two files have had (issue #1226)', () => {
  const DELETED = file('old-id', { seen: 2, modified: 1 }, { seen: 5, deleted: true });

  it('writes the file created at the path of a deleted one, and names the other', async () => {
    const { uploads, result } = await roll_back_in_place(
      [DELETED, file('new-id', { seen: 5, modified: 4 })],
      10,
    );

    expect(uploads).toEqual([`${REPORT} = new-id`]);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 1, interrupted: false });
    expect(result.errors).toEqual([
      expect.stringMatching(/^\/Plans\/Report\.docx: .*old-id.*new-id.*by its ID/),
    ]);
  });

  it('writes the deleted file when the cutoff is before the new one was created', async () => {
    const recreated_later = file('new-id', { seen: 5, modified: 4 });

    const { uploads, result } = await roll_back_in_place([DELETED, recreated_later], 3);

    expect(uploads).toEqual([`${REPORT} = old-id`]);
    expect(result.errors).toEqual([expect.stringMatching(/new-id|no stored version/)]);
  });

  it.each<[string, DriveFileVersionIndexView[], number, string]>([
    [
      'a new file, modified before the cutoff, that only a later backup saw',
      [DELETED, file('new-id', { seen: 5, modified: 3 })],
      4,
      'new-id',
    ],
    [
      'an upload that kept a date older than the deleted file',
      [DELETED, file('new-id', { seen: 5, modified: 1 })],
      10,
      'new-id',
    ],
    [
      'the earlier file, when an upload with an old date first appears after the cutoff',
      [DELETED, file('new-id', { seen: 5, modified: 1 })],
      3,
      'old-id',
    ],
    [
      'a new file when both have the same modification time',
      [
        file('old-id', { seen: 2, modified: 2 }, { seen: 5, deleted: true }),
        file('new-id', { seen: 5, modified: 2 }),
      ],
      10,
      'new-id',
    ],
    [
      'a new file when no row has a modification time',
      [file('old-id', { seen: 2 }, { seen: 5, deleted: true }), file('new-id', { seen: 5 })],
      10,
      'new-id',
    ],
    [
      'the one a backup saw first, when no backup is older than the cutoff',
      [file('old-id', { seen: 6, modified: 1 }), file('new-id', { seen: 8, modified: 2 })],
      4,
      'old-id',
    ],
    [
      'the file that may have been there, once a backup saw the other gone',
      [
        file('old-id', { seen: 2, modified: 1 }, { seen: 5, deleted: true }),
        file('new-id', { seen: 8, modified: 1 }),
      ],
      6,
      'new-id',
    ],
    [
      'a file created at the cutoff itself',
      [DELETED, file('new-id', { seen: 5, modified: 4 })],
      4,
      'new-id',
    ],
  ])('writes %s', async (_case, indexes, cutoff, winner) => {
    const { uploads, result } = await roll_back_in_place(indexes, cutoff);

    expect(uploads).toEqual([`${REPORT} = ${winner}`]);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
  });

  it('knows from its newer row that a moved file had left the path', async () => {
    const moved = file(
      'moved-id',
      { seen: 2, modified: 1 },
      { seen: 5, modified: 1, path: '/Archive/Report.docx' },
    );
    const reused = file('new-id', { seen: 8, modified: 1 });

    // With `--path`, only the moved file's older row is in scope.
    const { uploads, result } = await roll_back_in_place([moved, reused], 6, '/Plans');

    expect(uploads).toEqual([`${REPORT} = new-id`]);
    expect(result.errors).toEqual([expect.stringContaining('moved-id')]);
  });

  it('does not take a date from before a file was moved to the path as its presence there', async () => {
    const was_there = file('old-id', { seen: 2, modified: 1 }, { seen: 9, deleted: true });
    const moved_in = file(
      'moved-id',
      { seen: 4, modified: 3, path: '/Drafts/Report.docx' },
      { seen: 9, modified: 3 },
    );

    const { uploads } = await roll_back_in_place([was_there, moved_in], 5);

    expect(uploads).toEqual([`${REPORT} = old-id`]);
  });

  it('writes neither when the index cannot say which was there', async () => {
    const { uploads, result } = await roll_back_in_place(
      [file('id-a', { seen: 2, modified: 1 }), file('id-b', { seen: 2, modified: 1 })],
      10,
    );

    expect(uploads).toEqual([]);
    expect(result).toMatchObject({ files_restored: 0, files_skipped: 2 });
    expect(result.errors).toEqual([
      expect.stringMatching(/id-a.*does not show/),
      expect.stringMatching(/id-b.*does not show/),
    ]);
  });

  it('compares paths without case and in either Unicode form', async () => {
    const { uploads } = await roll_back_in_place(
      [
        file('old-id', { seen: 2, path: '/Plans/caf\u00e9.docx' }, { seen: 5, deleted: true }),
        file('new-id', { seen: 5, path: '/PLANS/Cafe\u0301.docx' }),
      ],
      10,
    );

    expect(uploads).toEqual(['drive-1:/PLANS/Cafe\u0301.docx = new-id']);
  });

  it('writes the same path in two drives', async () => {
    const { uploads, result } = await roll_back_in_place(
      [file('id-1', { seen: 2 }), file('id-2', { seen: 2, drive_id: 'drive-2' })],
      10,
    );

    expect(uploads).toHaveLength(2);
    expect(result).toMatchObject({ files_restored: 2, files_skipped: 0, errors: [] });
  });

  it('writes one of three files that have had the path', async () => {
    const { uploads, result } = await roll_back_in_place(
      [
        file('id-1', { seen: 2 }, { seen: 4, deleted: true }),
        file('id-2', { seen: 4 }, { seen: 6, deleted: true }),
        file('id-3', { seen: 6 }),
      ],
      10,
    );

    expect(uploads).toEqual([`${REPORT} = id-3`]);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 2 });
  });
});

describe('copies of two files that have had one path (issue #1226)', () => {
  const before = new Date(march(10));

  it('writes both', async () => {
    const { uploads, result } = await roll_back(
      [
        file('old-id', { seen: 2, modified: 1 }, { seen: 5, deleted: true }),
        file('new-id', { seen: 5, modified: 4 }),
      ],
      { before },
    );

    expect(uploads).toEqual([
      'drive-1:/Plans/Report (restored 2026-03-01T00-00-00Z).docx = old-id',
      'drive-1:/Plans/Report (restored 2026-03-04T00-00-00Z).docx = new-id',
    ]);
    expect(result).toMatchObject({ files_restored: 2, errors: [] });
  });

  it('names the file whose copy would get the name of the other', async () => {
    const indexes = [
      file('old-id', { seen: 2, modified: 1 }, { seen: 5, deleted: true }),
      file('new-id', { seen: 5, modified: 1 }),
    ];
    for (const order of [indexes, [...indexes].reverse()]) {
      const { uploads, result } = await roll_back(order, { before });

      expect(uploads).toEqual([
        'drive-1:/Plans/Report (restored 2026-03-01T00-00-00Z).docx = new-id',
      ]);
      expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
      expect(result.errors).toEqual([expect.stringMatching(/old-id.*same name.*new-id/)]);
    }
  });
});
