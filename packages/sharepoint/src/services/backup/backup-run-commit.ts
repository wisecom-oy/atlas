import { classify_empty_run } from '@wisecom/atlas-drive/backup/run-outcome/empty-run-classifier';
import { resolve_saved_cursor_binding } from '@wisecom/atlas-drive/shared/delta-cursor/cursor-snapshot-binding';
import type {
  HeldOwnerLease,
  SnapshotChainLink,
  SharePointBackupResult,
  SharePointDeltaCursor,
} from '@wisecom/atlas-types';
import {
  build_delta_cursor,
  build_empty_result,
  build_run_version_indexes,
  build_snapshot_manifest,
  build_success_result,
  persist_snapshot_backup,
  type SiteRunFigures,
} from '@/services/backup/backup-builders';
import type { SharePointLibraryScanResult } from '@/services/backup/backup-library-scan';
import type {
  OpenedSiteBackup,
  SiteBackupPorts,
  SiteBackupResume,
} from '@/services/backup/backup-run-start';

/** What a finished scan commits: the run, its scan, and the cursor and figures it saves and reports. */
export interface SiteRunCommit {
  readonly opened: OpenedSiteBackup;
  readonly start: SiteBackupResume;
  readonly scan: SharePointLibraryScanResult;
  /** How the snapshot joins the chain of the ones before it. */
  readonly link: SnapshotChainLink;
  readonly cursor: SharePointDeltaCursor;
  readonly figures: SiteRunFigures;
}

/** Builds the cursor the run saves, bound to the snapshot it writes or the one it leaves newest. */
export async function resolve_run_cursor(
  opened: OpenedSiteBackup,
  scan: SharePointLibraryScanResult,
  start: SiteBackupResume,
): Promise<SharePointDeltaCursor> {
  const { run } = opened;
  return build_delta_cursor(
    run,
    run.tracking,
    scan.failed_items,
    // The snapshot this run writes, or the one it leaves as the newest when nothing changed.
    await resolve_saved_cursor_binding(
      scan.entries.length > 0 ? run.snapshot_id : undefined,
      start.resume.previous_cursor,
      async () => start.head,
    ),
  );
}

/**
 * Commits the run and builds its result: a snapshot when the scan collected entries, otherwise the
 * version index and cursor alone.
 */
export async function commit_backup_run(
  ports: SiteBackupPorts,
  lease: HeldOwnerLease,
  commit: SiteRunCommit,
): Promise<SharePointBackupResult> {
  if (commit.scan.entries.length === 0) return commit_empty_run(ports, lease, commit);
  return commit_snapshot_run(ports, lease, commit);
}

/**
 * Writes the version index and then the cursor of a run that collected no entries, and builds its
 * no-snapshot result.
 */
async function commit_empty_run(
  ports: SiteBackupPorts,
  lease: HeldOwnerLease,
  commit: SiteRunCommit,
): Promise<SharePointBackupResult> {
  const { run } = commit.opened;
  const { scan, cursor, figures } = commit;
  // Versions captured before the run lost its entries (a library-level
  // failure discards them) are still on the wire and still watermarked:
  // the rows have to land before the cursor that tells the next run to
  // skip those versions, or that history is unreachable forever.
  lease.assert_held();
  await ports.file_indexes.write_run_index(
    run.ctx,
    run.site_id,
    run.snapshot_id,
    build_run_version_indexes(run, [], scan.version_rows),
  );
  lease.assert_held();
  await ports.cursors.save(run.ctx, cursor);
  return build_empty_result(
    run.site_id,
    figures,
    true, // cursor_updated: the cursor was saved just above
    // `healthy`, not just `!interrupted`: a failed item still counts as processed, so a run
    // whose every file failed would otherwise read as `no_changes` when the truth is that
    // the changes did not land. An unhealthy run's reason is its errors.
    figures.healthy
      ? await classify_empty_run({
          previous_kind_by_file_id: run.tracking.previous_kind_by_file_id,
          files_processed: scan.files_processed,
          find_latest_snapshot: async () => commit.start.head,
        })
      : undefined,
  );
}

/** Writes the snapshot manifest, its version index and the cursor, then builds the result. */
async function commit_snapshot_run(
  ports: SiteBackupPorts,
  lease: HeldOwnerLease,
  commit: SiteRunCommit,
): Promise<SharePointBackupResult> {
  const { run, manifest_created_at } = commit.opened;
  const { scan, cursor, figures } = commit;
  const snapshot = build_snapshot_manifest(run, scan.entries, {
    created_at: manifest_created_at,
    site_url: run.options.site_url,
    site_display_name: run.options.site_display_name,
    object_lock: commit.start.retention.object_lock,
    ...commit.link,
  });
  await persist_snapshot_backup(
    run,
    {
      manifests: ports.manifests,
      file_indexes: ports.file_indexes,
      cursors: ports.cursors,
      lease,
    },
    {
      snapshot,
      entries: scan.entries,
      cursor,
      collected_rows: scan.version_rows,
    },
  );

  return build_success_result(run.site_id, snapshot, figures);
}
