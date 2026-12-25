import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { append_recrawl_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { track_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/tombstone-tracking';
import type { SharePointDocumentLibrary, SharePointManifestRepository } from '@wisecom/atlas-types';
import {
  scan_all_libraries,
  type SharePointLibraryScanResult,
} from '@/services/backup/backup-library-scan';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';

/** A finished scan, and the damaged manifests its re-crawl comparison left out. */
export interface SiteBackupScan {
  readonly result: SharePointLibraryScanResult;
  readonly skipped_manifests: string[];
}

/**
 * Scans every library, adds a tombstone for each file a completed re-crawl no longer lists, reports
 * the run as finalizing, and marks the scan interrupted when the caller asked the run to stop.
 */
export async function scan_backup_run(
  manifests: SharePointManifestRepository,
  run: SiteBackupRun,
  libraries: SharePointDocumentLibrary[],
): Promise<SiteBackupScan> {
  const { ctx, site_id, options, previous_cursor } = run;
  const scan = await scan_all_libraries(run, libraries, previous_cursor?.failed_items ?? {});
  const listed_entries = scan.entries.length;
  const skipped_manifests = await append_recrawl_tombstones(scan, () =>
    manifests.list_readable_snapshots_by_site(ctx, site_id),
  );
  track_tombstones(run.tracking, scan.entries.slice(listed_entries));

  emit_operation_progress(options, {
    operation: 'backup',
    workload: 'sharepoint',
    phase: 'finalizing',
    processed: scan.items_processed,
  });
  scan.interrupted ||= options.should_interrupt?.() === true;
  return { result: scan, skipped_manifests };
}
