import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { build_drive_delta_cursor } from '@/backup/snapshot-build/saved-delta-cursor';
import {
  BUILD_TIME,
  CURSOR_PROGRESS,
  ONEDRIVE_OWNER,
  ONEDRIVE_SCOPED_CURSOR_JSON,
  ONEDRIVE_WHOLE_DRIVE_CURSOR_JSON,
  SHAREPOINT_CURSOR_JSON,
  SHAREPOINT_SITE,
  one_file_tracking,
} from './provider-output.fixtures';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BUILD_TIME);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('build_drive_delta_cursor', () => {
  it('writes the owning segment first and the scope just before updated_at', () => {
    const ownership = { owner: ONEDRIVE_OWNER, scope: { folder_scope: '/Projects' } };
    const cursor = build_drive_delta_cursor(
      ownership,
      CURSOR_PROGRESS,
      one_file_tracking('/'),
      {},
      'snap-1',
    );
    const keys = Object.keys(cursor);

    expect(keys[0]).toBe('owner_id');
    expect(keys.slice(-4)).toEqual(['failed_items', 'folder_scope', 'updated_at', 'snapshot_id']);
  });

  it('copies the tracking maps in the order the run holds them', () => {
    const tracking = {
      previous_kind_by_file_id: {},
      previous_path_by_file_id: {},
      previous_name_by_file_id: {},
      previous_etag_by_file_id: {},
    };
    const ownership = { owner: SHAREPOINT_SITE, scope: {} };
    const cursor = build_drive_delta_cursor(ownership, CURSOR_PROGRESS, tracking, {}, null);

    expect(Object.keys(cursor).slice(2, 6)).toEqual(Object.keys(tracking));
  });

  it('records the run version bookkeeping and binds to the given snapshot', () => {
    const ownership = { owner: SHAREPOINT_SITE, scope: {} };
    const cursor = build_drive_delta_cursor(
      ownership,
      CURSOR_PROGRESS,
      one_file_tracking('/'),
      {},
      null,
    );

    expect(cursor.version_watermark_by_file_id).toBe(CURSOR_PROGRESS.versions.watermarks);
    expect(cursor.pending_versions_by_file_id).toBe(CURSOR_PROGRESS.versions.pending);
    expect(cursor).not.toHaveProperty('versions_read_etag_by_file_id');
    expect(cursor.snapshot_id).toBeNull();
    expect(cursor.updated_at).toBe('2025-03-15T10:00:00.000Z');
  });
});

describe("the eTag a file's versions were read at (issue #1158)", () => {
  it('is saved with the cursor', () => {
    const read_etags = { 'item-1': 'e1' };
    const cursor = build_drive_delta_cursor(
      { owner: SHAREPOINT_SITE, scope: {} },
      { ...CURSOR_PROGRESS, versions: { ...CURSOR_PROGRESS.versions, read_etags } },
      one_file_tracking('/'),
      {},
      null,
    );

    expect(cursor.versions_read_etag_by_file_id).toBe(read_etags);
  });
});

describe('cursor serialization matches what each provider wrote before #1070', () => {
  it('reproduces a OneDrive cursor with and without a folder scope', () => {
    const tracking = one_file_tracking('/Documents');
    const scoped = build_drive_delta_cursor(
      { owner: ONEDRIVE_OWNER, scope: { folder_scope: '/Projects' } },
      CURSOR_PROGRESS,
      tracking,
      {},
      'snap-1',
    );
    const whole = build_drive_delta_cursor(
      { owner: ONEDRIVE_OWNER, scope: {} },
      CURSOR_PROGRESS,
      tracking,
      {},
      null,
    );

    expect(JSON.stringify(scoped)).toBe(ONEDRIVE_SCOPED_CURSOR_JSON);
    expect(JSON.stringify(whole)).toBe(ONEDRIVE_WHOLE_DRIVE_CURSOR_JSON);
  });

  it('reproduces a SharePoint cursor', () => {
    const cursor = build_drive_delta_cursor(
      { owner: SHAREPOINT_SITE, scope: {} },
      CURSOR_PROGRESS,
      one_file_tracking('/Shared Documents'),
      {},
      'snap-1',
    );

    expect(JSON.stringify(cursor)).toBe(SHAREPOINT_CURSOR_JSON);
  });
});
