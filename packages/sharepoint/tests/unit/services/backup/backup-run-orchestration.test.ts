import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import type {
  FailedItemLedger,
  SharePointDeltaCursor,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { SharePointBackupService } from '@/services/backup/backup.service';
import type { SharePointLibraryScanResult } from '@/services/backup/backup-library-scan';
import { summarize_run_figures } from '@/services/backup/backup-run-report';

/** Issue #1088: how one SharePoint backup run is put together. */
const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

function harness() {
  const drive = stub_graph_drive('library-documents');
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    SITE,
  );
  const connector = {
    list_document_libraries: async () => [{ drive_id: drive.drive_id, drive_name: 'Documents' }],
    fetch_delta: async (_tenant: string, _site: string, _drive: string, link?: string) =>
      drive.delta(link),
    fetch_item_by_id: async () => undefined,
    download_file_content: async (item: { item_id: string; etag?: string }) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    list_file_versions: async () => [],
  };
  const service = new SharePointBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      save: stores.save_manifest,
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_site: stores.list_readable_snapshots,
    } as never,
    {
      load_version_watermarks: stores.load_version_watermarks,
      write_run_index: stores.write_run_index,
    } as never,
    { load: stores.load_cursor, save: stores.save_cursor } as never,
    stub_owner_leases().leases,
  );
  return { drive, service };
}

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

describe('SharePoint backup run orchestration (issue #1088)', () => {
  it('reports a run stopped while it finalises as interrupted, not complete', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    let stop_requested = false;

    const result = await h.service.backup_site('tenant-1', SITE, {
      // The stop lands once the scan is over, so only the check after the scan can see it.
      on_progress: (event) => {
        if (event.phase === 'finalizing') stop_requested = true;
      },
      should_interrupt: () => stop_requested,
    });

    expect(result.interrupted).toBe(true);
    expect(result.summary.healthy).toBe(false);
  });

  it('lists the outlived cursor, then the packages, then the failed items', () => {
    const figures = summarize_run_figures(scan_with_warnings(), 'Cursor outlived its snapshot');

    expect(figures.warnings).toEqual([
      'Cursor outlived its snapshot',
      'OneNote notebooks detected: 1 (2 section file(s) backed up as ordinary files).',
      'Notebook Plans: incomplete',
      expect.stringMatching(/^Not backed up: Budget\.xlsx \(item-1\)/),
    ]);
  });
});
