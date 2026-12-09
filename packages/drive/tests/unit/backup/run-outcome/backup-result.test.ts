import { describe, it, expect } from 'vitest';
import {
  build_drive_empty_result,
  build_drive_success_result,
  unscanned_drive_run_counts,
  type DriveRunCounts,
} from '@/backup/run-outcome/backup-result';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';

const OWNER: DriveOwnerSegment<{ owner_id: string }> = {
  id: 'owner-1',
  field: { owner_id: 'owner-1' },
};
const SITE: DriveOwnerSegment<{ site_id: string }> = {
  id: 'site-1',
  field: { site_id: 'site-1' },
};

const COUNTS: DriveRunCounts = {
  files_stored: 3,
  files_deduplicated: 1,
  deleted_items: 1,
  versions_stored: 4,
  versions_unavailable: 0,
  errors: [],
  warnings: ['w'],
  interrupted: false,
  healthy: true,
};

// What each provider's `build_empty_result` and `build_success_result` returned for these figures
// before #1070 moved the common part here.
const SUMMARY_TAIL =
  '"files_stored":3,"files_deduplicated":1,"deleted_items":1,"cursor_updated":true';
const COUNTS_TAIL =
  '"versions_stored":4,"versions_unavailable":0,"errors":[],"warnings":["w"],"healthy":true';

describe('unscanned_drive_run_counts', () => {
  it('reports zero counts with the given verdict', () => {
    const counts = unscanned_drive_run_counts({
      errors: ['e'],
      warnings: [],
      interrupted: true,
      healthy: false,
    });

    expect(JSON.stringify(counts)).toBe(
      '{"files_stored":0,"files_deduplicated":0,"deleted_items":0,"versions_stored":0,"versions_unavailable":0,"errors":["e"],"warnings":[],"interrupted":true,"healthy":false}',
    );
  });
});

describe('build_drive_empty_result', () => {
  it('reports no snapshot, no changed files and the cursor as saved or not (issue #693)', () => {
    const subject = { owner: OWNER, scanned: { drives_scanned: 2 } };
    const result = build_drive_empty_result(subject, COUNTS, false);

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.files_changed).toBe(0);
    expect(result.summary.snapshot_created).toBe(false);
    expect(result.summary.cursor_updated).toBe(false);
    expect(result.summary).not.toHaveProperty('no_snapshot_reason');
  });

  it('reproduces the OneDrive result', () => {
    const subject = { owner: OWNER, scanned: { drives_scanned: 2 } };
    const result = build_drive_empty_result(subject, COUNTS, true, 'no_changes');

    expect(JSON.stringify(result)).toBe(
      `{"owner_id":"owner-1","interrupted":false,"summary":{"drives_scanned":2,"files_changed":0,${SUMMARY_TAIL},"snapshot_created":false,"no_snapshot_reason":"no_changes",${COUNTS_TAIL}}}`,
    );
    expect(Object.keys(result)).toEqual(['owner_id', 'snapshot', 'interrupted', 'summary']);
  });

  it('reproduces the SharePoint result', () => {
    const subject = { owner: SITE, scanned: { libraries_scanned: 2 } };
    const result = build_drive_empty_result(subject, COUNTS, true, 'no_changes');

    expect(JSON.stringify(result)).toBe(
      `{"site_id":"site-1","interrupted":false,"summary":{"libraries_scanned":2,"files_changed":0,${SUMMARY_TAIL},"snapshot_created":false,"no_snapshot_reason":"no_changes",${COUNTS_TAIL}}}`,
    );
  });
});

describe('build_drive_success_result', () => {
  const SNAPSHOT = { snapshot_id: 'snap-1', entries: [{}, {}] };

  it('counts the snapshot entries as changed files and reports the cursor saved', () => {
    const subject = { owner: SITE, scanned: { libraries_scanned: 1 } };
    const result = build_drive_success_result(subject, SNAPSHOT, COUNTS);

    expect(result.snapshot).toBe(SNAPSHOT);
    expect(result.summary.files_changed).toBe(2);
    expect(result.summary.cursor_updated).toBe(true);
    expect(result.summary.snapshot_created).toBe(true);
    expect(result.summary).not.toHaveProperty('no_snapshot_reason');
  });

  it('reproduces the OneDrive and SharePoint results', () => {
    const onedrive = build_drive_success_result(
      { owner: OWNER, scanned: { drives_scanned: 2 } },
      SNAPSHOT,
      COUNTS,
    );
    const sharepoint = build_drive_success_result(
      { owner: SITE, scanned: { libraries_scanned: 2 } },
      SNAPSHOT,
      COUNTS,
    );
    const snapshot_json = JSON.stringify(SNAPSHOT);

    expect(JSON.stringify(onedrive)).toBe(
      `{"owner_id":"owner-1","snapshot":${snapshot_json},"interrupted":false,"summary":{"drives_scanned":2,"files_changed":2,${SUMMARY_TAIL},"snapshot_created":true,${COUNTS_TAIL}}}`,
    );
    expect(JSON.stringify(sharepoint)).toBe(
      `{"site_id":"site-1","snapshot":${snapshot_json},"interrupted":false,"summary":{"libraries_scanned":2,"files_changed":2,${SUMMARY_TAIL},"snapshot_created":true,${COUNTS_TAIL}}}`,
    );
  });
});
