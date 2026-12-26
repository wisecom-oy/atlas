import { describe, expect, it, vi } from 'vitest';
import type { DriveDeltaItem, DriveManifestEntry } from '@/drive-ports';
import { has_folder_index, type DriveFolderIndex } from '@/backup/folder-moves/folder-index';
import { plan_folder_moves } from '@/backup/folder-moves/folder-move-plan';
import { settle_folder_moves } from '@/backup/folder-moves/folder-move-settlement';

const INDEX: DriveFolderIndex = {
  d1: { name: '', root_id: 'root' },
  a: { name: 'A', parent_id: 'd1' },
  b: { name: 'B', parent_id: 'a' },
};

function item(item_id: string, fields: Partial<DriveDeltaItem> = {}): DriveDeltaItem {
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

function entry(file_id: string, fields: Partial<DriveManifestEntry> = {}): DriveManifestEntry {
  return {
    file_id,
    drive_id: 'd1',
    file_name: `${file_id}.txt`,
    parent_path: '/A',
    size_bytes: 3,
    storage_key: `data/${file_id}`,
    checksum: `sum-${file_id}`,
    backup_at: '2026-12-01T00:00:00Z',
    change_type: 'created',
    ...fields,
  };
}

function tracking(paths: Record<string, string> = {}) {
  return {
    previous_path_by_file_id: paths,
    previous_name_by_file_id: {} as Record<string, string>,
    folder_by_item_id: INDEX,
  };
}

const RENAMED = item('a', { file_name: 'Renamed' });
const listing = (items: DriveDeltaItem[], enumerated = false) => ({
  drive_id: 'd1',
  items,
  enumerated,
});
const loader = (...entries: DriveManifestEntry[]) =>
  vi.fn(async () => new Map(entries.map((one) => [one.file_id, one])));

describe('plan_folder_moves', () => {
  it('resolves an item path by its parent id when Graph sends none', async () => {
    const file = item('f', { kind: 'file', parent_id: 'b', parent_path: '/' });

    const plan = await plan_folder_moves(listing([RENAMED, file]), tracking(), loader());

    expect(plan.items[1]?.parent_path).toBe('/Renamed/B');
  });

  it('reads no earlier snapshot when no indexed folder changed its path', async () => {
    const load = loader(entry('f'));

    await plan_folder_moves(
      listing([item('a'), item('new', { parent_id: 'a' })]),
      tracking(),
      load,
    );

    expect(load).not.toHaveBeenCalled();
  });

  it('relocates nothing on a full listing, which returns every item itself', async () => {
    const load = loader(entry('gone'));

    const plan = await plan_folder_moves(
      listing([item('root', { is_root: true }), RENAMED], true),
      tracking(),
      load,
    );

    expect(plan.relocated).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(plan.next_index).toMatchObject({ a: { name: 'Renamed' } });
  });

  it('relocates a nested folder entry with its metadata, and skips other drives', async () => {
    const nested = entry('b', { kind: 'folder', file_name: 'B', folder_color: { color_hex: '6' } });
    const foreign = entry('foreign', { drive_id: 'd2' });
    const plan = await plan_folder_moves(listing([RENAMED]), tracking(), loader(nested, foreign));

    const entries: DriveManifestEntry[] = [];
    settle_folder_moves('d1', plan, tracking(), entries);

    expect(entries).toEqual([
      expect.objectContaining({
        file_id: 'b',
        kind: 'folder',
        parent_path: '/Renamed',
        folder_color: { color_hex: '6' },
        change_type: 'moved',
      }),
    ]);
  });

  it('drops the index when a listed folder has a parent it does not hold', async () => {
    const stray = item('stray', { parent_id: 'unknown' });

    const plan = await plan_folder_moves(listing([RENAMED, stray]), tracking(), loader(entry('f')));

    expect(plan.relocated).toEqual([]);
    expect(has_folder_index(plan.next_index, 'd1')).toBe(false);
  });

  it('drops the index when the earlier snapshots cannot be read', async () => {
    const plan = await plan_folder_moves(listing([RENAMED]), tracking(), async () => undefined);

    expect(plan.relocated).toEqual([]);
    expect(has_folder_index(plan.next_index, 'd1')).toBe(false);
  });
});

describe('settle_folder_moves', () => {
  it('leaves an item that has an entry from this run alone', async () => {
    const maps = tracking({ f: '/A' });
    const plan = await plan_folder_moves(listing([RENAMED]), maps, loader(entry('f')));
    const entries = [entry('f', { parent_path: '/Elsewhere', change_type: 'updated' })];

    settle_folder_moves('d1', plan, maps, entries);

    expect(entries).toHaveLength(1);
    expect(maps.previous_path_by_file_id['f']).toBe('/A');
    expect(maps.folder_by_item_id['a']?.name).toBe('Renamed');
  });

  it('records the path without an entry when the newest entry is already there', async () => {
    const maps = tracking({ f: '/A' });
    const load = loader(entry('f', { parent_path: '/Renamed' }));
    const plan = await plan_folder_moves(listing([RENAMED]), maps, load);
    const entries: DriveManifestEntry[] = [];

    settle_folder_moves('d1', plan, maps, entries);

    expect(entries).toEqual([]);
    expect(maps.previous_path_by_file_id['f']).toBe('/Renamed');
  });
});
