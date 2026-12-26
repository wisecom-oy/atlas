import { describe, expect, it } from 'vitest';
import type { DriveFileVersionIndexView } from '@/drive-ports';
import { select_versions_to_restore } from '@/versioning/version-selection';

const BEFORE = new Date('2026-03-10T00:00:00Z');

/** An index of one file with one version, whose ID is its own path. */
function file_at(path: string): DriveFileVersionIndexView {
  const cut = path.lastIndexOf('/');
  return {
    file_id: path,
    versions: [
      {
        snapshot_id: 'snap-1',
        backup_at: '2026-03-01T00:00:00.000Z',
        drive_id: 'drive-1',
        file_name: path.slice(cut + 1),
        parent_path: path.slice(0, cut) || '/',
        size_bytes: 1,
        storage_key: 'key',
        checksum: 'sum',
        change_type: 'updated',
        version_id: '1.0',
      },
    ],
  };
}

function selected_by_path(paths: readonly string[], path_prefix: string): string[] {
  const { selected } = select_versions_to_restore(paths.map(file_at), {
    before: BEFORE,
    path_prefix,
  });
  return selected.map(({ file_id }) => file_id);
}

/** Issue #1231: a path scope compared case, and a file reference did not. */
describe('spellings of one path in version restore', () => {
  it.each([
    ['another case', '/docs/plans', '/Docs/Plans/a.txt'],
    ['another case outside ASCII', '/\u00c4\u00c4NI', '/\u00e4\u00e4ni/a.txt'],
    ['a decomposed form in another case', '/CAFE\u0301', '/caf\u00e9/a.txt'],
    // The lower case of U+0130 is two characters long, so the stored path and its key differ in
    // length: a boundary taken from one of them must not be used in the other.
    ['a capital whose lower case is longer', '/\u0130\u0130', '/\u0130\u0130/a.txt'],
    ['the lower case of such a capital', '/i\u0307i\u0307', '/\u0130\u0130/a.txt'],
    [
      'a capital sigma at the end of a folder name',
      '/\u039f\u0394\u039f\u03a3',
      '/\u03bf\u03b4\u03bf\u03c2/a.txt',
    ],
  ])('takes %s for the same folder', (_case, prefix, path) => {
    expect(selected_by_path([path], prefix)).toEqual([path]);
  });

  it('accepts the path of one file in another case', () => {
    const paths = ['/Docs/Report.docx', '/Docs/Report.docx.bak'];

    expect(selected_by_path(paths, '/docs/report.docx')).toEqual(['/Docs/Report.docx']);
  });

  it.each(['/docs', '/Docs', '/DOCS/'])('does not let %s select a sibling folder', (prefix) => {
    const siblings = ['/Docs Archive/a.txt', '/docs.old/a.txt', '/Documents/a.txt', '/Docs.txt'];

    expect(selected_by_path(['/Docs/a.txt', ...siblings], prefix)).toEqual(['/Docs/a.txt']);
  });

  it('does not let a longer lower case shift the end of the folder name', () => {
    const paths = ['/\u0130/a.txt', '/\u0130a/a.txt', '/\u0130 b/a.txt', '/i/a.txt'];

    expect(selected_by_path(paths, '/\u0130')).toEqual(['/\u0130/a.txt']);
  });

  it.each(['/', '', '\\', '//'])('takes %j for the whole drive', (prefix) => {
    const paths = ['/a.txt', '/Docs/b.txt'];

    expect(selected_by_path(paths, prefix)).toEqual(paths);
  });

  it('selects a stored path without a leading slash, with and without a scope', () => {
    const paths = ['Docs/a.txt'];

    expect(selected_by_path(paths, '/docs')).toEqual(paths);
    expect(selected_by_path(paths, '/')).toEqual(paths);
  });

  it.each([
    ['/Docs/Report.docx', '/docs/REPORT.docx'],
    ['/caf\u00e9/a.txt', '/CAFE\u0301/A.TXT'],
    ['/\u0130/a.txt', '/i\u0307/a.txt'],
  ])('matches %s as a file reference and as a path scope alike', (path, spelling) => {
    const by_reference = select_versions_to_restore([file_at(path)], {
      file_ref: spelling,
      before: BEFORE,
    });

    expect(by_reference.selected.map(({ file_id }) => file_id)).toEqual([path]);
    expect(selected_by_path([path], spelling)).toEqual([path]);
  });
});
