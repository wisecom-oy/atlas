import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type {
  BackupProgressReporter,
  FailedItemLedger,
  OneDriveBackupOptions,
  OneDriveDeltaCursor,
  OneDriveFileVersion,
  OneDriveSnapshotManifest,
  OperationProgressEvent,
} from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { OneDriveBackupService } from '@/services/backup/backup.service';
import type { DriveScanAccumulators } from '@/services/backup/backup-drive-processor';
import { summarize_run_figures } from '@/services/backup/backup-run-report';

/**
 * Issue #1088: how one OneDrive backup run is put together. A stop request that lands while the
 * run finalises, the phase it closes on, the versions it reports, and the progress display it
 * closes when opening the run fails.
 */
const OWNER = '00000000-0000-0000-0000-00000000abcd';

const VERSIONS: OneDriveFileVersion[] = [
  { version_id: '2.0', last_modified_at: '2026-02-01T00:00:00Z', size_bytes: 20 },
  { version_id: '1.0', last_modified_at: '2026-01-01T00:00:00Z', size_bytes: 10 },
];

function harness() {
  const drive = stub_graph_drive();
  const stores = stub_drive_stores<OneDriveSnapshotManifest, OneDriveDeltaCursor>(
    'onedrive',
    OWNER,
  );
  const connector = {
    list_drives: async () => [{ drive_id: drive.drive_id, drive_name: 'OneDrive' }],
    fetch_delta: vi.fn(async (_tenant: string, _owner: string, _drive: string, link?: string) =>
      drive.delta(link),
    ),
    fetch_item_by_id: async () => undefined,
    download_file_content: async (item: { item_id: string; etag?: string }) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    list_file_versions: vi.fn(async () => VERSIONS),
    download_file_version: vi.fn(stub_drive_version_download()),
  };
  const file_indexes = {
    load_version_watermarks: vi.fn(stores.load_version_watermarks),
    write_run_index: stores.write_run_index,
  };
  const service = new OneDriveBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      save: stores.save_manifest,
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_owner: stores.list_readable_snapshots,
    } as never,
    file_indexes as never,
    { load: stores.load_cursor, save: stores.save_cursor } as never,
    stub_owner_leases().leases,
  );
  const run = (options: OneDriveBackupOptions = {}) =>
    service.backup_onedrive('tenant-1', OWNER, options);
  return { drive, connector, file_indexes, run };
}

/** A progress display that records whether it was closed. */
function progress_display(): BackupProgressReporter {
  return {
    set_status: () => {},
    mark_active: () => {},
    update_active: () => {},
    update_paging: () => {},
    mark_done: () => {},
    mark_all_pending_interrupted: () => {},
    mark_error: () => {},
    update_total: () => {},
    finish: vi.fn(),
  };
}

const FAILED_ITEMS: FailedItemLedger = {
  'item-1': {
    item_id: 'item-1',
    drive_id: 'drive-1',
    name: 'Budget.xlsx',
    reason: 'download failed',
    attempts: 1,
    first_failed_at: '2026-11-01T00:00:00.000Z',
    last_failed_at: '2026-11-01T00:00:00.000Z',
  },
};

/** A finished scan that left a OneNote notebook incomplete and one file un-backed-up. */
function scan_with_warnings(): DriveScanAccumulators {
  return {
    entries: [],
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    failed_items: FAILED_ITEMS,
    errors: [],
    drives_scanned: 1,
    items_processed: 3,
    files_processed: 3,
    interrupted: false,
    package_report: {
      notebooks_detected: 1,
      section_files_backed_up: 2,
      warnings: ['Notebook Plans: incomplete'],
    },
    version_rows: new Map(),
    recrawls: [],
  };
}

describe('OneDrive backup run orchestration (issue #1088)', () => {
  it('reports a run stopped while it finalises as interrupted, not complete', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    let stop_requested = false;

    const result = await h.run({
      // The stop lands once the scan is over, so only the check after the scan can see it.
      on_progress: (event) => {
        if (event.phase === 'finalizing') stop_requested = true;
      },
      should_interrupt: () => stop_requested,
    });

    expect(result.interrupted).toBe(true);
    expect(result.summary.healthy).toBe(false);
  });

  it('closes the progress stream of an interrupted run on the interrupted phase', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    let stop_requested = false;
    h.connector.fetch_delta.mockImplementation(async (_t, _o, _d, link) => {
      stop_requested = true;
      return h.drive.delta(link);
    });
    const events: OperationProgressEvent[] = [];

    const result = await h.run({
      on_progress: (event) => events.push(event),
      should_interrupt: () => stop_requested,
    });

    expect(result.interrupted).toBe(true);
    expect(events.at(-1)).toMatchObject({ operation: 'backup', phase: 'interrupted' });
    expect(events.map((event) => event.phase)).not.toContain('completed');
  });

  it('reports the versions it stored in the run summary', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');

    const result = await h.run();

    expect(h.connector.download_file_version).toHaveBeenCalledTimes(2);
    expect(result.summary.versions_stored).toBe(2);
  });

  it('closes the progress display when opening the run fails', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    h.file_indexes.load_version_watermarks.mockRejectedValue(new Error('index read failed'));
    const display = progress_display();

    await expect(h.run({ create_progress: () => display })).rejects.toThrow('index read failed');

    expect(display.finish).toHaveBeenCalledTimes(1);
  });

  it('lists the outlived cursor, then the packages, then the failed items', () => {
    const version_stats = {
      total_versions_stored: 0,
      total_versions_unavailable: 0,
      total_versions_failed: 0,
    };

    const figures = summarize_run_figures(
      scan_with_warnings(),
      version_stats,
      'Cursor outlived its snapshot',
    );

    expect(figures.warnings).toEqual([
      'Cursor outlived its snapshot',
      'OneNote notebooks detected: 1 (2 section file(s) backed up as ordinary files).',
      'Notebook Plans: incomplete',
      expect.stringMatching(/^Not backed up: Budget\.xlsx \(item-1\)/),
    ]);
  });
});
