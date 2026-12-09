import { describe, expect, it } from 'vitest';
import type { FailedItemLedger } from '@wisecom/atlas-types';
import type { SharePointLibraryScanResult } from '@/services/backup/backup-library-scan';
import { summarize_run_figures } from '@/services/backup/backup-run-report';

/** Issue #1088: the order a SharePoint run summary lists its warnings in. */
const FAILED_ITEMS: FailedItemLedger = {
  'item-1': {
    item_id: 'item-1',
    drive_id: 'library-documents',
    name: 'Budget.xlsx',
    reason: 'download failed',
    attempts: 1,
    first_failed_at: '2026-11-01T00:00:00.000Z',
    last_failed_at: '2026-11-01T00:00:00.000Z',
  },
};

/** A finished scan that left a OneNote notebook incomplete and one file un-backed-up. */
function scan_with_warnings(): SharePointLibraryScanResult {
  return {
    entries: [],
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    errors: [],
    failed_items: FAILED_ITEMS,
    version_stats: {
      total_versions_stored: 0,
      total_versions_unavailable: 0,
      total_versions_failed: 0,
    },
    version_rows: new Map(),
    package_reports: [
      {
        notebooks_detected: 1,
        section_files_backed_up: 2,
        warnings: ['Notebook Plans: incomplete'],
      },
    ],
    libraries_scanned: 1,
    items_processed: 3,
    files_processed: 3,
    interrupted: false,
    recrawls: [],
  };
}

describe('SharePoint run warnings (issue #1088)', () => {
  it('lists the outlived cursor, then the packages, then the failed items', () => {
    const figures = summarize_run_figures(scan_with_warnings(), 'Cursor outlived its snapshot');

    expect(figures.warnings).toEqual([
      'Cursor outlived its snapshot',
      expect.stringMatching(/^OneNote notebooks detected: 1/),
      'Notebook Plans: incomplete',
      expect.stringMatching(/^Not backed up: Budget\.xlsx \(item-1\)/),
    ]);
  });
});
