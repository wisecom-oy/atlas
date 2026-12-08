import { describe, expect, it } from 'vitest';
import { group_container_totals } from '@/services/stats/full-snapshot-container-totals';

const item = (container_id: string, size_bytes: number, extra_size_bytes = 0) => ({
  container_id,
  size_bytes,
  extra_count: extra_size_bytes > 0 ? 1 : 0,
  extra_size_bytes,
});

describe('group_container_totals', () => {
  it('keeps the listed order, empty containers included, and adds extras to the size', () => {
    const grouped = group_container_totals(
      [
        { id: 'c1', name: 'First' },
        { id: 'c2', name: 'Empty' },
      ],
      [item('c1', 100, 40), item('c1', 10)],
    );

    expect(grouped.rows).toEqual([
      {
        id: 'c1',
        name: 'First',
        item_count: 2,
        total_size_bytes: 150,
        extra_count: 1,
        extra_size_bytes: 40,
      },
      {
        id: 'c2',
        name: 'Empty',
        item_count: 0,
        total_size_bytes: 0,
        extra_count: 0,
        extra_size_bytes: 0,
      },
    ]);
    expect(grouped.totals).toEqual({
      item_count: 2,
      total_size_bytes: 150,
      extra_count: 1,
      extra_size_bytes: 40,
    });
  });

  it('adds every extra an item carries, not one per item', () => {
    const three_extras = {
      container_id: 'c1',
      size_bytes: 10,
      extra_count: 3,
      extra_size_bytes: 90,
    };

    const grouped = group_container_totals(
      [{ id: 'c1', name: 'First' }],
      [three_extras, item('c1', 5, 20)],
    );

    expect(grouped.rows[0]).toMatchObject({ extra_count: 4, extra_size_bytes: 110 });
    expect(grouped.totals).toEqual({
      item_count: 2,
      total_size_bytes: 125,
      extra_count: 4,
      extra_size_bytes: 110,
    });
  });

  it('labels a container the list lacks with its ID, after the listed ones', () => {
    const grouped = group_container_totals([{ id: 'c1', name: 'First' }], [item('orphan', 7)]);

    expect(grouped.rows.map((row) => [row.id, row.name, row.item_count])).toEqual([
      ['c1', 'First', 0],
      ['orphan', 'orphan', 1],
    ]);
    expect(grouped.totals.total_size_bytes).toBe(7);
  });

  it('returns no rows and zero totals for an empty snapshot', () => {
    expect(group_container_totals([], [])).toEqual({
      rows: [],
      totals: { item_count: 0, total_size_bytes: 0, extra_count: 0, extra_size_bytes: 0 },
    });
  });
});
