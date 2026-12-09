import { describe, expect, it } from 'vitest';
import {
  compare_full_snapshot_entries,
  full_snapshot_containers_differ,
  new_full_snapshot_id,
} from '@/services/backup/full-snapshot-entry-changes';
import { item, ITEM_RULES, type Item } from './full-snapshot-backup-rig';

describe('compare_full_snapshot_entries', () => {
  it('counts moved, rewritten, re-sided and new items as changed, and missing ones as removed', () => {
    const previous = [item('same'), item('moved'), item('body'), item('side'), item('gone')];
    const entries: Item[] = [
      item('same'),
      item('moved', 'box-b'),
      { ...item('body'), storage_key: 'k-new' },
      { ...item('side'), side_key: 'photo' },
      item('new'),
    ];

    expect(compare_full_snapshot_entries(ITEM_RULES, previous, entries)).toEqual({
      changed: 4,
      removed: 1,
      refreshed: 0,
    });
  });

  it('counts an unchanged entry as refreshed only when the workload says so', () => {
    const rules = {
      ...ITEM_RULES,
      is_refreshed: (prior: Item, entry: Item) => prior.note !== entry.note,
    };
    const previous = [item('a'), item('b')];
    const entries = [{ ...item('a'), note: 'filled in' }, item('b')];

    expect(compare_full_snapshot_entries(rules, previous, entries)).toEqual({
      changed: 0,
      removed: 0,
      refreshed: 1,
    });
    expect(compare_full_snapshot_entries(ITEM_RULES, previous, entries).refreshed).toBe(0);
  });
});

describe('full_snapshot_containers_differ', () => {
  it('finds no difference without a previous snapshot, and any field change otherwise', () => {
    const records = [{ box_id: 'a', display_name: 'A' }];

    expect(full_snapshot_containers_differ(undefined, records)).toBe(false);
    expect(full_snapshot_containers_differ(records, [{ box_id: 'a', display_name: 'A' }])).toBe(
      false,
    );
    expect(full_snapshot_containers_differ(records, [{ box_id: 'a', display_name: 'B' }])).toBe(
      true,
    );
  });
});

describe('new_full_snapshot_id', () => {
  it('builds <prefix><ms>-<hex> and is unique per call', () => {
    const first = new_full_snapshot_id('x-snap-', 1700000000000);

    expect(first).toMatch(/^x-snap-1700000000000-[0-9a-f]{6}$/);
    expect(first).not.toBe(new_full_snapshot_id('x-snap-', 1700000000000));
  });
});
