import { describe, expect, it } from 'vitest';
import { file_id_of, restore_versions, type SiteSpec } from './version-restore-library.fixtures';

/** Issue #1226: an in-place rollback wrote every file that has had a path to that path. */
const PROJECTS = { drive_id: 'drive-new', drive_name: 'Projects' };
const DOCUMENTS = { drive_id: 'drive-docs', drive_name: 'Documents' };
const SITE_LIBRARIES: SiteSpec = { libraries: [DOCUMENTS, PROJECTS] };
const IN_PLACE = { before: new Date('2026-04-01T00:00:00Z'), placement: 'in-place' } as const;

describe('SharePoint in-place rollback of a path that two files have had (issue #1226)', () => {
  const FIRST = { drive_id: 'drive-docs', backup_at: '2026-03-02T00:00:00.000Z' };
  const SECOND = {
    drive_id: 'drive-docs',
    file_name: 'Report.docx',
    backup_at: '2026-03-05T00:00:00.000Z',
  };

  it('writes the file the last backup saw there, in any index order', async () => {
    for (const versions of [
      [FIRST, SECOND],
      [SECOND, FIRST],
    ]) {
      const { result, files } = await restore_versions(versions, SITE_LIBRARIES, IN_PLACE);

      expect(Object.keys(files)).toEqual(['drive-docs:/Plans/Report.docx']);
      expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
      expect(result.errors).toEqual([expect.stringContaining(`file ${file_id_of(FIRST)},`)]);
    }
  });

  it('settles it the same way for every spelling of --path (issue #1231)', async () => {
    for (const path_prefix of ['/Plans', '/plans']) {
      const { result, files } = await restore_versions([FIRST, SECOND], SITE_LIBRARIES, {
        ...IN_PLACE,
        path_prefix,
      });

      expect(Object.keys(files)).toEqual(['drive-docs:/Plans/Report.docx']);
      expect(result.errors).toEqual([expect.stringContaining(`file ${file_id_of(FIRST)},`)]);
    }
  });

  it('writes the same path in two libraries', async () => {
    const { result, files } = await restore_versions(
      [FIRST, { ...FIRST, drive_id: 'drive-new' }],
      SITE_LIBRARIES,
      IN_PLACE,
    );

    expect(Object.keys(files)).toHaveLength(2);
    expect(result).toMatchObject({ files_restored: 2, files_skipped: 0, errors: [] });
  });

  it('settles two files of one deleted library the same way', async () => {
    const old_first = { ...FIRST, drive_id: 'drive-old' };
    const old_second = { ...SECOND, drive_id: 'drive-old' };
    const named = {
      file_id: file_id_of(old_first),
      drive_id: 'drive-old',
      library_name: 'Projects',
      change_type: 'created',
    } as const;

    const { result, files } = await restore_versions(
      [old_second, old_first],
      { ...SITE_LIBRARIES, snapshots: [[named]] },
      IN_PLACE,
    );

    expect(Object.keys(files)).toEqual(['drive-new:/Plans/Report.docx']);
    expect(result.errors).toEqual([
      expect.stringMatching(/file drive-old-report\.docx from deleted library drive-old/),
    ]);
  });
});
