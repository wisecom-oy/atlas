import { revisit_pending_versions } from '@wisecom/atlas-drive/versioning/pending-version-revisit';
import { accumulate_version_stats } from '@/services/backup/backup-builders';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

/**
 * Captures the versions still owed by the library's pending files that this run's delta and
 * retries did not present, and adds the outcome to the run's version totals (issue #1071). Returns
 * whether the run was interrupted during it.
 */
async function revisit_library_pending_versions(
  run: SiteBackupRun,
  drive_id: string,
): Promise<boolean> {
  const { connector, ctx, tenant_id, site_id, options, version_stats } = run;
  const outcome = await revisit_pending_versions({
    scope: {
      keys: SHAREPOINT_KEYS,
      connector,
      ctx,
      owner_id: site_id,
      snapshot_id: run.snapshot_id,
      abort_signal: options.abort_signal,
    },
    drive_id,
    versions: run.versions,
    fetch_item: (item_id) =>
      connector.fetch_item_by_id({ tenant_id, owner_id: site_id, drive_id }, item_id),
    should_interrupt: options.should_interrupt,
  });
  accumulate_version_stats(outcome.totals, version_stats, (stored, unavailable, failed) => {
    version_stats.total_versions_stored = stored;
    version_stats.total_versions_unavailable = unavailable;
    version_stats.total_versions_failed = failed;
  });
  return outcome.interrupted;
}

/**
 * Revisits the library's pending versions once its items are processed, unless the library was
 * already cut short. Returns whether the library ends interrupted.
 */
export async function finish_library_pending_versions(
  run: SiteBackupRun,
  drive_id: string,
  interrupted: boolean,
): Promise<boolean> {
  if (interrupted) return true;
  return await revisit_library_pending_versions(run, drive_id);
}
