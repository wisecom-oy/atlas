import { describe, expect, it } from 'vitest';
import { sum_newest_snapshot_bytes } from '@/services/stats/newest-snapshot-bytes';

const at = (day: number): Date => new Date(Date.UTC(2026, 0, day));

describe('sum_newest_snapshot_bytes', () => {
  it('counts an unchanged owner once, however many snapshots it has', () => {
    const snapshots = [1, 2, 3, 4].map((day) => ({
      owner_id: 'team-1',
      created_at: at(day),
      size_bytes: 1000,
    }));
    expect(sum_newest_snapshot_bytes(snapshots)).toBe(1000);
  });

  it('takes each owner newest snapshot, in any order, and adds the owners up', () => {
    expect(
      sum_newest_snapshot_bytes([
        { owner_id: 'a', created_at: at(3), size_bytes: 300 },
        { owner_id: 'b', created_at: at(1), size_bytes: 50 },
        { owner_id: 'a', created_at: at(5), size_bytes: 320 },
        { owner_id: 'a', created_at: at(4), size_bytes: 310 },
      ]),
    ).toBe(370);
  });

  it('is 0 with no snapshots', () => {
    expect(sum_newest_snapshot_bytes([])).toBe(0);
  });
});
