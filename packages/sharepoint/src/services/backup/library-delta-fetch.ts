import type {
  SharePointDeltaItem,
  SharePointDeltaResult,
  SharePointDocumentLibrary,
} from '@wisecom/atlas-types';
import { assert_delta_listing_complete } from '@wisecom/atlas-drive/backup/delta-scan/delta-listing-end';
import { lists_whole_drive } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import {
  plan_folder_moves,
  type FolderMovePlan,
} from '@wisecom/atlas-drive/backup/folder-moves/folder-move-plan';
import { select_indexed_resume_link } from '@wisecom/atlas-drive/backup/folder-moves/indexed-delta-resume';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';

/** One library's delta, the link it resumed from, and what its folder changes mean. */
export interface LibraryDelta {
  readonly delta: SharePointDeltaResult;
  /** Undefined when the library was listed in full. */
  readonly prev_delta: string | undefined;
  readonly folder_moves: FolderMovePlan<SharePointDeltaItem>;
}

/**
 * Fetches one library's delta from its saved link, or in full when there is none to resume, refuses
 * a listing that ended early, and resolves the items' paths. Touches no tracking, so a library that
 * throws here keeps its previous checkpoint.
 */
export async function fetch_library_delta(
  run: SiteBackupRun,
  library: SharePointDocumentLibrary,
): Promise<LibraryDelta> {
  const { drive_id } = library;
  const saved_link =
    run.options.force_full === true
      ? undefined
      : run.previous_cursor?.delta_link_by_drive[drive_id];
  const prev_delta = select_indexed_resume_link(run.tracking, drive_id, saved_link);
  const fetched = await run.connector.fetch_delta(
    { tenant_id: run.tenant_id, owner_id: run.site_id, drive_id },
    prev_delta,
  );
  assert_delta_listing_complete(fetched, `library ${drive_id}`);
  const folder_moves = await plan_folder_moves(
    { drive_id, items: fetched.items, enumerated: lists_whole_drive(fetched, prev_delta) },
    run.tracking,
    run.capture.load_previous_entries,
  );
  return { delta: { ...fetched, items: folder_moves.items }, prev_delta, folder_moves };
}
