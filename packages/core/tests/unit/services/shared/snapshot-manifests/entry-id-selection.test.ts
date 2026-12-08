import { describe, expect, it } from 'vitest';
import { NotFoundError } from '@wisecom/atlas-types';

import { select_entries_by_id } from '@/services/shared/snapshot-manifests/entry-id-selection';

interface Entry {
  readonly id: string;
}

const ENTRIES: Entry[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const SELECTOR = { id_of: (entry: Entry) => entry.id, noun: 'item' };

describe('select_entries_by_id', () => {
  it('selects every entry when no IDs are given', () => {
    expect(select_entries_by_id(ENTRIES, undefined, SELECTOR)).toEqual({
      entries: ENTRIES,
      unmatched_ids: [],
    });
  });

  it('selects the listed entries in snapshot order', () => {
    const selection = select_entries_by_id(ENTRIES, ['c', 'a'], SELECTOR);

    expect(selection.entries.map((entry) => entry.id)).toEqual(['a', 'c']);
    expect(selection.unmatched_ids).toEqual([]);
  });

  it('reports each ID that matched nothing once, next to the ones that matched', () => {
    const selection = select_entries_by_id(ENTRIES, ['x', 'b', 'x', 'y'], SELECTOR);

    expect(selection.entries.map((entry) => entry.id)).toEqual(['b']);
    expect(selection.unmatched_ids).toEqual(['x', 'y']);
  });

  it('matches IDs exactly, case included', () => {
    expect(() => select_entries_by_id(ENTRIES, ['A'], SELECTOR)).toThrow(
      new NotFoundError('No item in the snapshot matches "A"'),
    );
  });

  it('rejects an empty list rather than selecting everything', () => {
    expect(() => select_entries_by_id(ENTRIES, [], SELECTOR)).toThrow(
      new NotFoundError('No item IDs were given; omit the list to restore every item'),
    );
  });
});
