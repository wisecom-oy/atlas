import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  append_recrawl_tombstones,
  fold_newest_entries,
} from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { rebuild_folder_index } from '@wisecom/atlas-drive/backup/folder-moves/folder-index';
import { forget_folder_metadata } from '@wisecom/atlas-drive/backup/metadata-capture/folder-metadata-observation';
import type {
  ReadableManifestListing,
  SharePointDocumentLibrary,
  SharePointManifestEntry,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import type { SharePointLibraryScanResult } from '@/services/backup/backup-library-scan';
import type { SiteBackupResume } from '@/services/backup/backup-run-start';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';
import { check_unlisted_libraries } from '@/services/shared/removed-library-check';

type ListSnapshots = () => Promise<ReadableManifestListing<SharePointSnapshotManifest>>;

/**
 * Records every backed-up file of a library that no longer exists as deleted, and drops what the
 * cursor holds for it, so that a library that returns is read in full and recorded again. `libraries`
 * is the site's complete listing; a listing that failed ended the run before its scan.
 *
 * Returns the damaged manifests the comparison left out. Leaving them out is safe for the reason
 * `append_recrawl_tombstones` gives for a whole-drive re-crawl.
 */
export async function record_removed_libraries(
  run: SiteBackupRun,
  start: SiteBackupResume,
  libraries: readonly SharePointDocumentLibrary[],
  scan: SharePointLibraryScanResult,
  list_snapshots: ListSnapshots,
): Promise<string[]> {
  if (scan.interrupted) return [];
  const missing = await find_missing_libraries(run, start, libraries, scan, list_snapshots);
  if (missing.length === 0) return [];
  const site = { tenant_id: run.tenant_id, owner_id: run.site_id };
  const { removed, unlisted, undecided } = await check_unlisted_libraries(
    run.connector,
    site,
    missing,
  );
  for (const drive_id of unlisted) {
    logger.warn(
      `Library ${drive_id} exists, but the site no longer lists it; its changes were not backed up`,
    );
  }
  for (const [drive_id, reason] of undecided) {
    scan.errors.push(`Library ${drive_id} is no longer listed; checking for deletion: ${reason}`);
  }
  keep_delta_links(
    run,
    start,
    missing.filter((drive_id) => !removed.has(drive_id)),
  );
  if (removed.size === 0) return [];

  const { manifests } = await list_snapshots();
  const nothing_left = { returned_item_ids: new Set<string>() };
  const recorded = {
    entries: scan.entries,
    deleted_items: 0,
    recrawls: [...removed].map((drive_id) => ({ drive_id, ...nothing_left })),
  };
  const unreadable_keys = await append_recrawl_tombstones(recorded, list_snapshots);
  scan.deleted_items += recorded.deleted_items;
  forget_removed_libraries(run, scan, removed, manifests);
  logger.info(
    `Recorded ${recorded.deleted_items} item(s) of ${removed.size} deleted library(ies) as deleted`,
  );
  return unreadable_keys;
}

/**
 * The libraries the backup knows and the listing does not name.
 *
 * A resumed run reads them off its cursor and the newest snapshot, which it already holds. The
 * snapshot adds a library whose first read never finished, because that one has no delta link. A
 * run that read a library in full may have no such cursor, and compares all snapshots anyway.
 */
async function find_missing_libraries(
  run: SiteBackupRun,
  start: SiteBackupResume,
  libraries: readonly SharePointDocumentLibrary[],
  scan: SharePointLibraryScanResult,
  list_snapshots: ListSnapshots,
): Promise<string[]> {
  const read_in_full = run.previous_cursor === undefined || scan.recrawls.length > 0;
  const entries: readonly SharePointManifestEntry[] = read_in_full
    ? fold_newest_entries((await list_snapshots()).manifests)
    : (start.head.manifest?.entries ?? []);
  const known = new Set(Object.keys(run.previous_cursor?.delta_link_by_drive ?? {}));
  for (const entry of entries) if (entry.change_type !== 'deleted') known.add(entry.drive_id);
  for (const { drive_id } of libraries) known.delete(drive_id);
  known.delete('');
  return [...known];
}

/**
 * Keeps the stored delta link of a library nothing was decided about, so the next run asks again.
 * A full run starts its cursor without links and would otherwise forget the library.
 */
function keep_delta_links(
  run: SiteBackupRun,
  start: SiteBackupResume,
  drive_ids: readonly string[],
): void {
  const stored_links = start.resume.watermark_cursor?.delta_link_by_drive ?? {};
  for (const drive_id of drive_ids) {
    const link = run.delta_link_by_drive[drive_id] ?? stored_links[drive_id];
    if (link !== undefined) run.delta_link_by_drive[drive_id] = link;
  }
}

/**
 * Drops the delta link, folder index, tracking, failed files and pending versions of the removed libraries. The
 * files come from the manifests and not from this run's tombstones, because a run that died before
 * it saved its cursor has already recorded those.
 */
function forget_removed_libraries(
  run: SiteBackupRun,
  scan: SharePointLibraryScanResult,
  removed: ReadonlySet<string>,
  manifests: readonly SharePointSnapshotManifest[],
): void {
  const { tracking, versions, delta_link_by_drive } = run;
  for (const drive_id of removed) {
    delete delta_link_by_drive[drive_id];
    tracking.folder_by_item_id = rebuild_folder_index(
      tracking.folder_by_item_id ?? {},
      drive_id,
      [],
    );
  }
  for (const { drive_id, file_id } of fold_newest_entries(manifests)) {
    if (!removed.has(drive_id)) continue;
    delete tracking.previous_path_by_file_id[file_id];
    delete tracking.previous_name_by_file_id[file_id];
    delete tracking.previous_etag_by_file_id[file_id];
    delete tracking.previous_kind_by_file_id[file_id];
    forget_folder_metadata(tracking, file_id);
    delete versions.pending[file_id];
  }
  scan.failed_items = Object.fromEntries(
    Object.entries(scan.failed_items).filter(([, item]) => !removed.has(item.drive_id)),
  );
}
