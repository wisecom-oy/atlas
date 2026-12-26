import { describe, expect, it } from 'vitest';
import type { SharePointChangeType, SharePointManifestEntry } from '@wisecom/atlas-types';
import { LastLibraryNames } from '@/services/restore/last-library-names';

type Row = [
  file: string,
  day: number,
  change_type: SharePointChangeType,
  library_name: string | undefined,
];

/** The name found for a library after its entries were added in the given order, newest first. */
function last_name(...rows: Row[]): string | undefined {
  const names = new LastLibraryNames(new Set(['drive-old']));
  for (const [file_id, day, change_type, library_name] of rows) {
    names.add({
      file_id,
      drive_id: 'drive-old',
      change_type,
      library_name,
      backup_at: new Date(Date.UTC(2026, 0, day)).toISOString(),
    } as SharePointManifestEntry);
  }
  return names.name_of('drive-old');
}

describe('LastLibraryNames', () => {
  it('takes the newest name, whichever file carries it', () => {
    expect(last_name(['b', 5, 'updated', 'Projects'], ['a', 1, 'created', 'Drafts'])).toBe(
      'Projects',
    );
  });

  // The backup that records a deleted library writes a deletion for every file at one time, each
  // with the name its own last entry had.
  it('is not misled by the deletions of a renamed library, in either order', () => {
    const history: Row[] = [
      ['b', 5, 'updated', 'Projects'],
      ['b', 1, 'created', 'Drafts'],
      ['a', 1, 'created', 'Drafts'],
    ];
    const deleted_a: Row = ['a', 9, 'deleted', 'Drafts'];
    const deleted_b: Row = ['b', 9, 'deleted', 'Projects'];

    expect(last_name(deleted_a, deleted_b, ...history)).toBe('Projects');
    expect(last_name(deleted_b, deleted_a, ...history)).toBe('Projects');
  });

  it('is not misled by a file that moved with its folder and kept the old name', () => {
    expect(
      last_name(
        ['a', 7, 'moved', 'Drafts'],
        ['b', 5, 'updated', 'Projects'],
        ['a', 1, 'created', 'Drafts'],
      ),
    ).toBe('Projects');
  });

  it('counts a deletion that carries a name the file did not have before', () => {
    expect(last_name(['a', 7, 'deleted', 'Projects'], ['a', 1, 'created', 'Drafts'])).toBe(
      'Projects',
    );
  });

  it('falls back to deletions only when they agree on the name', () => {
    expect(last_name(['a', 9, 'deleted', 'Projects'], ['b', 9, 'deleted', 'Projects'])).toBe(
      'Projects',
    );
    expect(
      last_name(['a', 9, 'deleted', 'Drafts'], ['b', 9, 'deleted', 'Projects']),
    ).toBeUndefined();
  });

  it('knows no name when none was recorded', () => {
    expect(last_name(['a', 1, 'created', undefined])).toBeUndefined();
  });
});
