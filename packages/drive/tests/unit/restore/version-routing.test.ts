import { describe, expect, it } from 'vitest';
import type { DriveFileVersionRecord } from '@/drive-ports';
import {
  conflict_behavior_of,
  describe_version_failure,
  route_to_recorded_drives,
  type RoutedVersion,
} from '@/restore/version-routing';

const SELECTED = {
  file_id: 'file-1',
  original_path: '/Plans/report.docx',
  version: { drive_id: 'drive-1' } as DriveFileVersionRecord,
};
const RECORDED: RoutedVersion = { ...SELECTED, drive_id: 'drive-1' };
const BARRED: RoutedVersion = { ...SELECTED, drive_id: 'drive-2', occupied_error: 'path taken' };

describe('version routing', () => {
  it('sends every version to its recorded drive by default, free to overwrite in place', () => {
    const routing = route_to_recorded_drives([SELECTED]);

    expect(routing).toEqual({ routed: [RECORDED], files_skipped: 0, errors: [] });
    expect(conflict_behavior_of(RECORDED, 'in-place')).toBe('replace');
    expect(conflict_behavior_of(RECORDED, 'copy')).toBe('fail');
  });

  it('never overwrites with a version barred from it', () => {
    expect(conflict_behavior_of(BARRED, 'in-place')).toBe('fail');
  });

  // Graph answers 409 to the upload itself, or to the last chunk of an upload session.
  it.each([
    ['a request', { statusCode: 409 }],
    ['the last chunk of an upload session', { status_code: 409 }],
  ])('reports the taken path when %s is refused', (_case, status) => {
    const err = Object.assign(new Error('nameAlreadyExists'), status);

    expect(describe_version_failure(BARRED, err)).toBe('/Plans/report.docx: path taken');
    expect(describe_version_failure(RECORDED, err)).toBe('/Plans/report.docx: nameAlreadyExists');
  });

  it('reports any other failure as itself', () => {
    const err = Object.assign(new Error('Forbidden'), { statusCode: 403 });

    expect(describe_version_failure(BARRED, err)).toBe('/Plans/report.docx: Forbidden');
  });
});
