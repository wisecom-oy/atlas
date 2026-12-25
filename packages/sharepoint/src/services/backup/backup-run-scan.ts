import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { append_recrawl_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { track_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/tombstone-tracking';
import type { SharePointDocumentLibrary, SharePointManifestRepository } from '@wisecom/atlas-types';
import {
  scan_all_libraries,
  type SharePointLibraryScanResult,
} from '@/services/backup/backup-library-scan';
import type { SiteBackupResume } from '@/services/backup/backup-run-start';
import { record_removed_libraries } from '@/services/backup/removed-library-tombstones';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';

/** A finished scan, and the damaged manifests its re-crawl comparison left out. */
export interface SiteBackupScan {
  readonly result: SharePointLibraryScanResult;
  readonly skipped_manifests: string[];
}

/**
 * Scans every library, adds a tombstone for each file a completed re-crawl no longer lists and for
 * each file of a library that no longer exists, reports the run as finalizing, and marks the scan
 * interrupted when the caller asked the run to stop.
 */
export async function scan_backup_run(
  repository: SharePointManifestRepository,
  run: SiteBackupRun,
  libraries: SharePointDocumentLibrary[],
  start: SiteBackupResume,
): Promise<SiteBackupScan> {
  const { ctx, site_id, options, previous_cursor } = run;
  const manifests = read_snapshots_once(repository);
  const scan = await scan_all_libraries(run, libraries, previous_cursor?.failed_items ?? {});
  const listed_entries = scan.entries.length;
  const skipped_manifests = await append_recrawl_tombstones(scan, () =>
    manifests.list_readable_snapshots_by_site(ctx, site_id),
  );
  track_tombstones(run.tracking, scan.entries.slice(listed_entries));

  const removed_library_skips = await record_removed_libraries(run, start, libraries, scan, () =>
    manifests.list_readable_snapshots_by_site(ctx, site_id),
  );
  append_all(skipped_manifests, removed_library_skips);

  emit_operation_progress(options, {
    operation: 'backup',
    workload: 'sharepoint',
    phase: 'finalizing',
    processed: scan.items_processed,
  });
  scan.interrupted ||= options.should_interrupt?.() === true;
  return { result: scan, skipped_manifests };
}

/** A site's readable snapshots, read from storage once for both tombstone comparisons. */
function read_snapshots_once(
  repository: SharePointManifestRepository,
): Pick<SharePointManifestRepository, 'list_readable_snapshots_by_site'> {
  let listing: ReturnType<SharePointManifestRepository['list_readable_snapshots_by_site']>;
  return {
    list_readable_snapshots_by_site: (ctx, site_id) =>
      (listing ??= repository.list_readable_snapshots_by_site(ctx, site_id)),
  };
}
