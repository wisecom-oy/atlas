import { describe, expect, it } from 'vitest';
import {
  file_id_of,
  restore_versions,
  type SiteSpec,
  type SnapshotSpec,
} from './version-restore-library.fixtures';

/**
 * Issue #1210: a version restore wrote every version to its recorded drive id, so a library deleted
 * and created again got none of its files.
 */
const DOCUMENTS = { drive_id: 'drive-docs', drive_name: 'Documents' };
const NEW_PROJECTS = { drive_id: 'drive-new', drive_name: 'Projects' };
const OLD = { drive_id: 'drive-old' };
const NEW = { drive_id: 'drive-new' };
const CUTOFF = new Date('2026-04-01T00:00:00Z');
const IN_PLACE = { before: CUTOFF, placement: 'in-place' } as const;

const OLD_CONTENT = 'drive-old-report.docx@2026-03-01T08:15:00.000Z';
const OLD_NAMED: SnapshotSpec = [
  {
    file_id: file_id_of(OLD),
    drive_id: 'drive-old',
    library_name: 'Projects',
    change_type: 'created',
    backup_at: '2026-03-02T00:00:00.000Z',
  },
];
const UNNAMED: SnapshotSpec = [
  { file_id: file_id_of(OLD), drive_id: 'drive-old', change_type: 'created' },
];
const RECREATED: SiteSpec = { libraries: [DOCUMENTS, NEW_PROJECTS], snapshots: [OLD_NAMED] };

describe('SharePoint version restore of a deleted library (issue #1210)', () => {
  it('writes into the library created again under the same name', async () => {
    const { result, files } = await restore_versions(
      [OLD, { drive_id: 'drive-docs' }],
      RECREATED,
      IN_PLACE,
    );

    expect(result).toMatchObject({ files_restored: 2, files_skipped: 0, errors: [] });
    expect(result.interrupted).toBe(false);
    expect(Object.keys(files).sort()).toEqual([
      'drive-docs:/Plans/report.docx',
      'drive-new:/Plans/report.docx',
    ]);
    expect(files['drive-new:/Plans/report.docx']).toBe(OLD_CONTENT);
  });

  it('skips its files with one error when no library matches, even a lone one', async () => {
    const { result, files } = await restore_versions(
      [OLD, { ...OLD, file_name: 'plan.docx' }],
      { libraries: [DOCUMENTS], snapshots: [OLD_NAMED] },
      IN_PLACE,
    );

    expect(files).toEqual({});
    expect(result).toMatchObject({ files_restored: 0, files_skipped: 2, interrupted: false });
    expect(result.errors).toEqual([
      expect.stringMatching(/library "Projects" .*no longer exists.*"Documents"/i),
    ]);
  });

  it('refuses to pick between two libraries with that name', async () => {
    const { result, files } = await restore_versions([OLD], {
      libraries: [NEW_PROJECTS, { drive_id: 'drive-other', drive_name: 'projects' }],
      snapshots: [OLD_NAMED],
    });

    expect(files).toEqual({});
    expect(result.errors).toEqual([expect.stringMatching(/2 libraries .*"Projects"/)]);
  });

  it.each<[string, readonly SnapshotSpec[]]>([
    ['no snapshot is left', []],
    ['its snapshots predate library names', [UNNAMED]],
  ])('names the library by its id when %s', async (_case, snapshots) => {
    const { result, files } = await restore_versions([OLD], {
      libraries: [NEW_PROJECTS],
      snapshots,
    });

    expect(files).toEqual({});
    expect(result).toMatchObject({ files_restored: 0, files_skipped: 1 });
    expect(result.errors).toEqual([expect.stringMatching(/drive-old.*name was not recorded/)]);
  });

  it('skips only its files when a damaged manifest may hold a newer name', async () => {
    const { result, files } = await restore_versions([OLD, { drive_id: 'drive-docs' }], {
      ...RECREATED,
      snapshots: ['damaged', OLD_NAMED],
    });

    expect(Object.keys(files)).toEqual([expect.stringContaining('drive-docs:')]);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
    expect(result.errors).toEqual([expect.stringMatching(/drive-old.*snap-2\.json/)]);
  });
});

describe('SharePoint version restore beside the files of a recreated library (issue #1210)', () => {
  it('keeps the recreated library\u2019s own version when both are selected in place', async () => {
    for (const versions of [
      [OLD, NEW],
      [NEW, OLD],
    ]) {
      const { result, files } = await restore_versions(versions, RECREATED, IN_PLACE);

      expect(files).toEqual({
        'drive-new:/Plans/report.docx': 'drive-new-report.docx@2026-03-01T08:15:00.000Z',
      });
      expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
      expect(result.errors).toEqual([expect.stringMatching(/report\.docx: .*drive-old/)]);
    }
  });

  it('never overwrites a file the recreated library got after the cutoff', async () => {
    const created_later = { ...NEW, modified: '2026-05-01T00:00:00.000Z' };

    const { result, files } = await restore_versions(
      [OLD, created_later],
      { ...RECREATED, live_files: ['drive-new:/Plans/report.docx'] },
      IN_PLACE,
    );

    expect(files).toEqual({ 'drive-new:/Plans/report.docx': 'live' });
    expect(result).toMatchObject({ files_restored: 0, files_skipped: 2 });
    expect(result.errors).toContainEqual(
      expect.stringMatching(/report\.docx: the current library "Projects" already has a file/),
    );
  });

  it('never overwrites a file no backup has seen, also for a single path', async () => {
    const { files } = await restore_versions(
      [OLD],
      { ...RECREATED, live_files: ['drive-new:/Plans/report.docx'] },
      { file_ref: '/Plans/report.docx', version_id: '1.0', placement: 'in-place' },
    );

    expect(files).toEqual({ 'drive-new:/Plans/report.docx': 'live' });
  });

  it('overwrites it when the operator names the deleted file by its id', async () => {
    const { result, files } = await restore_versions(
      [OLD, NEW],
      { ...RECREATED, live_files: ['drive-new:/Plans/report.docx'] },
      { file_ref: file_id_of(OLD).toUpperCase(), version_id: '1.0', placement: 'in-place' },
    );

    expect(result).toMatchObject({ files_restored: 1, errors: [] });
    expect(files).toEqual({ 'drive-new:/Plans/report.docx': OLD_CONTENT });
  });

  it('still replaces the files of a library that exists', async () => {
    const { result, files } = await restore_versions(
      [NEW, { ...OLD, file_name: 'plan.docx' }],
      { ...RECREATED, live_files: ['drive-new:/Plans/report.docx'] },
      IN_PLACE,
    );

    expect(result).toMatchObject({ files_restored: 2, errors: [] });
    expect(files['drive-new:/Plans/report.docx']).not.toBe('live');
  });

  it('takes the newest entry when two deleted libraries had the name', async () => {
    const older = { drive_id: 'drive-older', backup_at: '2026-02-01T00:00:00.000Z' };
    const both_named: SnapshotSpec = [
      ...OLD_NAMED,
      { ...OLD_NAMED[0], file_id: file_id_of(older), drive_id: 'drive-older' },
    ];

    const { result, files } = await restore_versions(
      [older, OLD],
      { ...RECREATED, snapshots: [both_named] },
      IN_PLACE,
    );

    expect(files).toEqual({ 'drive-new:/Plans/report.docx': OLD_CONTENT });
    expect(result.errors).toEqual([expect.stringContaining('drive-older')]);
  });

  it('writes both as copies beside the live file', async () => {
    const { result, files } = await restore_versions(
      [OLD, { ...NEW, modified: '2026-03-20T00:00:00.000Z' }],
      { ...RECREATED, live_files: ['drive-new:/Plans/report.docx'] },
    );

    expect(result).toMatchObject({ files_restored: 2, errors: [] });
    expect(files).toEqual({
      'drive-new:/Plans/report.docx': 'live',
      'drive-new:/Plans/report (restored 2026-03-01T08-15-00Z).docx': OLD_CONTENT,
      'drive-new:/Plans/report (restored 2026-03-20T00-00-00Z).docx':
        'drive-new-report.docx@2026-03-20T00:00:00.000Z',
    });
  });

  it('keeps the recreated library\u2019s copy when both copies get the same name', async () => {
    const { result, files } = await restore_versions([OLD, NEW], RECREATED);

    expect(Object.values(files)).toEqual(['drive-new-report.docx@2026-03-01T08:15:00.000Z']);
    expect(result.errors).toEqual([expect.stringMatching(/another selected file/)]);
  });
});

describe('SharePoint version restore of a library that may still exist (issue #1210)', () => {
  const RENAMED = { drive_id: 'drive-old', drive_name: 'Archive' };
  const unavailable = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });

  it.each<[string, SiteSpec]>([
    ['was renamed and kept its id', { libraries: [RENAMED, NEW_PROJECTS] }],
    ['is left out of the listing', { libraries: [NEW_PROJECTS], unlisted_exists: true }],
    ['cannot be read by id', { libraries: [NEW_PROJECTS], unlisted_exists: unavailable }],
    ['cannot be listed', { libraries: unavailable }],
  ])('writes over its own file in the recorded library when it %s', async (_case, site) => {
    const { result, files, list_snapshots } = await restore_versions(
      [OLD],
      { ...site, snapshots: [OLD_NAMED], live_files: ['drive-old:/Plans/report.docx'] },
      IN_PLACE,
    );

    expect(result).toMatchObject({ files_restored: 1, errors: [] });
    expect(files).toEqual({ 'drive-old:/Plans/report.docx': OLD_CONTENT });
    expect(list_snapshots).not.toHaveBeenCalled();
  });

  it('asks Graph for nothing but the listing when no library is missing', async () => {
    const { library_exists, list_snapshots } = await restore_versions([NEW], RECREATED);

    expect(library_exists).not.toHaveBeenCalled();
    expect(list_snapshots).not.toHaveBeenCalled();
  });
});
