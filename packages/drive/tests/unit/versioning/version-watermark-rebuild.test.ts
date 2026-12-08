import { describe, expect, it } from 'vitest';
import type { DriveFileVersionRecord } from '@/drive-ports';
import { rebuild_version_watermarks } from '@/versioning/version-index-store';
import { accumulate_version_stats } from '@/versioning/version-stats';

function row(overrides: Partial<DriveFileVersionRecord>): DriveFileVersionRecord {
  return {
    snapshot_id: 's1',
    backup_at: '2026-01-01T00:00:00Z',
    drive_id: 'd1',
    file_name: 'a.txt',
    parent_path: '/',
    size_bytes: 1,
    change_type: 'modified',
    ...overrides,
  } as DriveFileVersionRecord;
}

describe('rebuild_version_watermarks', () => {
  it('advances only on version-sync rows and keeps every id at the boundary timestamp', () => {
    const at = '2026-02-01T00:00:00Z';
    const watermarks = rebuild_version_watermarks({
      versions_by_file: new Map([
        [
          'f1',
          [
            row({ version_id: '1.0', last_modified_at: '2026-01-15T00:00:00Z' }),
            row({ version_id: '3.0', last_modified_at: at }),
            row({ version_id: '2.0', last_modified_at: at }),
            row({ last_modified_at: '2026-03-01T00:00:00Z' }),
          ],
        ],
        ['f2', [row({ last_modified_at: at })]],
      ]),
      unreadable_keys: [],
    });

    expect(watermarks).toEqual({ f1: { last_modified_at: at, version_ids: ['2.0', '3.0'] } });
  });
});

describe('accumulate_version_stats', () => {
  it('adds one file outcome to the running totals', () => {
    let totals: number[] = [];
    accumulate_version_stats(
      { new_versions_stored: 2, versions_unavailable: 1, versions_failed: 0 } as never,
      { total_versions_stored: 5, total_versions_unavailable: 0, total_versions_failed: 3 },
      (...next) => (totals = next),
    );
    expect(totals).toEqual([7, 1, 3]);
  });
});
