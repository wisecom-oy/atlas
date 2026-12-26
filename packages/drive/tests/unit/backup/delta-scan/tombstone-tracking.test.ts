import { describe, expect, it } from 'vitest';
import type { DriveDeltaItem } from '@/drive-ports';
import { classify_drive_change } from '@/backup/delta-scan/change-classifier';
import { is_tombstone_recorded, track_tombstones } from '@/backup/delta-scan/tombstone-tracking';

// Issue #1162: a recorded deletion kept the file's tracking, so an unchanged file that returned
// read as "no change" and its tombstone stayed the newest state.

const LIVE = {
  item_id: 'item-1',
  drive_id: 'drive-1',
  kind: 'file',
  file_name: 'Report.docx',
  parent_path: '/Documents',
  size_bytes: 8,
  deleted: false,
  etag: 'e1',
} as DriveDeltaItem;
const DELETED = { ...LIVE, file_name: '', parent_path: '', deleted: true } as DriveDeltaItem;

function tracking_of_two_files() {
  return {
    previous_path_by_file_id: { 'item-1': '/Documents', other: '/Documents' },
    previous_name_by_file_id: { 'item-1': 'Report.docx', other: 'Other.docx' },
    previous_etag_by_file_id: { 'item-1': 'e1', other: 'e2' },
    permission_digest_by_item_id: { 'item-1': 'd1', other: 'd2' },
    folder_color_by_item_id: {},
  };
}

function classify(item: DriveDeltaItem, tracking: ReturnType<typeof tracking_of_two_files>) {
  return classify_drive_change(
    'OneDrive',
    item,
    tracking.previous_path_by_file_id,
    tracking.previous_name_by_file_id,
    tracking.previous_etag_by_file_id,
  );
}

describe('track_tombstones', () => {
  it('forgets a tombstoned item and leaves the others alone', () => {
    const tracking = tracking_of_two_files();

    track_tombstones(tracking, [{ file_id: 'item-1' }]);

    expect(tracking).toEqual({
      previous_path_by_file_id: { other: '/Documents' },
      previous_name_by_file_id: { other: 'Other.docx' },
      previous_etag_by_file_id: { 'item-1': '', other: 'e2' },
      permission_digest_by_item_id: { other: 'd2' },
      folder_color_by_item_id: {},
    });
    expect(is_tombstone_recorded('item-1', tracking.previous_etag_by_file_id)).toBe(true);
    expect(is_tombstone_recorded('other', tracking.previous_etag_by_file_id)).toBe(false);
    expect(is_tombstone_recorded('unknown', tracking.previous_etag_by_file_id)).toBe(false);
  });

  it('makes a returned file with the same eTag new, and a repeated deletion no change', () => {
    const tracking = tracking_of_two_files();
    expect(classify(LIVE, tracking)).toBeUndefined();
    expect(classify(DELETED, tracking)).toBe('deleted');

    track_tombstones(tracking, [{ file_id: 'item-1' }]);

    expect(classify(LIVE, tracking)).toBe('created');
    expect(classify(DELETED, tracking)).toBeUndefined();
  });

  it('still reports the deletion of an item nothing is tracked for', () => {
    const tracking = tracking_of_two_files();

    expect(classify({ ...DELETED, item_id: 'unknown' }, tracking)).toBe('deleted');
  });
});
