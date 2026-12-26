import { describe, expect, it } from 'vitest';
import type { DriveDeltaItem } from '@/drive-ports';
import {
  create_folder_locator,
  drop_folder_index,
  has_folder_index,
  merge_listed_folders,
  rebuild_folder_index,
  type DriveFolderIndex,
} from '@/backup/folder-moves/folder-index';

const INDEX: DriveFolderIndex = {
  d1: { name: '', root_id: 'root' },
  a: { name: 'A', parent_id: 'd1' },
  b: { name: 'B', parent_id: 'a' },
  // Graph answers the same root item id for every drive of one site.
  d2: { name: '', root_id: 'root' },
  other: { name: 'Other', parent_id: 'd2' },
};

function folder(item_id: string, fields: Partial<DriveDeltaItem> = {}): DriveDeltaItem {
  return {
    item_id,
    drive_id: 'd1',
    kind: 'folder',
    file_name: item_id.toUpperCase(),
    parent_path: '/',
    parent_id: 'root',
    size_bytes: 0,
    deleted: false,
    ...fields,
  };
}

const ROOT = folder('root', { is_root: true, file_name: 'root' });

describe('create_folder_locator', () => {
  it('resolves the drive and path of a folder by its parents', () => {
    const locate = create_folder_locator(INDEX);

    expect(locate('d1')).toEqual({ drive_id: 'd1', path: '/' });
    expect(locate('b')).toEqual({ drive_id: 'd1', path: '/A/B' });
    expect(locate('other')).toEqual({ drive_id: 'd2', path: '/Other' });
  });

  it('answers undefined for an unknown folder, a missing parent and a cycle', () => {
    const locate = create_folder_locator({
      ...INDEX,
      orphan: { name: 'Orphan', parent_id: 'gone' },
      x: { name: 'X', parent_id: 'y' },
      y: { name: 'Y', parent_id: 'x' },
    });

    expect(['nope', 'orphan', 'x', 'y'].map(locate)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(locate('b')?.path).toBe('/A/B');
  });

  it('resolves a folder thousands of levels deep', () => {
    const deep: Record<string, { name: string; parent_id: string }> = {};
    for (let i = 0; i < 20_000; i++) deep[`f${i}`] = { name: 'x', parent_id: `f${i - 1}` };
    deep['f0'] = { name: 'x', parent_id: 'd1' };

    expect(create_folder_locator({ ...INDEX, ...deep })('f19999')?.path).toHaveLength(40_000);
  });
});

describe('merge_listed_folders', () => {
  it('applies renames, additions and deletions, and ignores files', () => {
    const next = merge_listed_folders(INDEX, 'd1', [
      folder('a', { file_name: 'Renamed' }),
      folder('c', { parent_id: 'a' }),
      folder('b', { deleted: true, file_name: '' }),
      folder('file', { kind: 'file' }),
    ]);

    const { b: _deleted, ...kept } = INDEX;
    expect(next).toStrictEqual({
      ...kept,
      a: { name: 'Renamed', parent_id: 'd1' },
      c: { name: 'C', parent_id: 'a' },
    });
    expect(INDEX['a']?.name).toBe('A');
  });

  it('keeps the last occurrence of a folder listed twice', () => {
    const next = merge_listed_folders(INDEX, 'd1', [
      folder('a', { file_name: 'First' }),
      folder('a', { file_name: 'Last' }),
    ]);

    expect(next['a']?.name).toBe('Last');
  });
});

describe('rebuild_folder_index', () => {
  it('drops the folders a full listing no longer returns, and only those of its drive', () => {
    const next = rebuild_folder_index(INDEX, 'd1', [ROOT, folder('a')]);

    expect(Object.keys(next).sort()).toEqual(['a', 'd1', 'd2', 'other']);
  });

  it('keys the root by its drive, wherever the listing names it', () => {
    const next = rebuild_folder_index({}, 'd1', [folder('a'), ROOT]);

    expect(next).toStrictEqual({
      d1: { name: '', root_id: 'root' },
      a: { name: 'A', parent_id: 'd1' },
    });
  });

  it('leaves the drive without an index when the listing has no root', () => {
    expect(has_folder_index(rebuild_folder_index({}, 'd1', [folder('a')]), 'd1')).toBe(false);
  });
});

describe('drop_folder_index', () => {
  it('forgets one drive and leaves the other indexed', () => {
    const next = drop_folder_index(INDEX, 'd1');

    expect(has_folder_index(next, 'd1')).toBe(false);
    expect(has_folder_index(next, 'd2')).toBe(true);
  });
});
