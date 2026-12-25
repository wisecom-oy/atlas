import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { WHOLE_OWNER_SCOPE } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-link';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { read_earlier_snapshots_once } from '@wisecom/atlas-drive/backup/delta-scan/earlier-snapshot-reads';
import { append_recrawl_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { track_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/tombstone-tracking';
import {
  link_run_to_chain,
  type DriveRunLink,
} from '@wisecom/atlas-drive/backup/snapshot-build/run-chain-link';
import type {
  SharePointDocumentLibrary,
  SharePointManifestEntry,
  SharePointManifestRepository,
} from '@wisecom/atlas-types';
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
  /** How the snapshot the run writes joins the chain of the ones before it. */
  readonly linked: DriveRunLink<SharePointManifestEntry>;
}

/**
 * Scans every library, adds a tombstone for each file a completed re-crawl no longer lists and for
 * each file of a library that no longer exists, reports the run as finalizing, marks the scan
 * interrupted when the caller asked the run to stop, and links the run to the snapshots before it.
 */
export async function scan_backup_run(
  repository: SharePointManifestRepository,
  run: SiteBackupRun,
  libraries: SharePointDocumentLibrary[],
  start: SiteBackupResume,
): Promise<SiteBackupScan> {
  const { ctx, site_id, options, previous_cursor } = run;
  const list_snapshots = read_earlier_snapshots_once(() =>
    repository.list_readable_snapshots_by_site(ctx, site_id),
  );
  const scan = await scan_all_libraries(run, libraries, previous_cursor?.failed_items ?? {});
  const listed_entries = scan.entries.length;
  const skipped_manifests = await append_recrawl_tombstones(scan, list_snapshots);
  track_tombstones(run.tracking, scan.entries.slice(listed_entries));

  const removed_library_skips = await record_removed_libraries(
    run,
    start,
    libraries,
    scan,
    list_snapshots,
  );
  append_all(skipped_manifests, removed_library_skips);

  emit_operation_progress(options, {
    operation: 'backup',
    workload: 'sharepoint',
    phase: 'finalizing',
    processed: scan.items_processed,
  });
  scan.interrupted ||= options.should_interrupt?.() === true;
  const linked = await link_run_to_chain({
    head: start.head,
    resumed_cursor: start.resume.previous_cursor,
    scopes: [WHOLE_OWNER_SCOPE],
    drives: libraries,
    recrawls: scan.recrawls,
    interrupted: scan.interrupted,
    entries: scan.entries,
    list_snapshots,
  });
  append_all(scan.entries, linked.carried_entries);
  return { result: scan, skipped_manifests, linked };
}
