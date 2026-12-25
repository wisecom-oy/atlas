import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import type { DriveOwnerRef, SharePointSiteConnector } from '@wisecom/atlas-types';

/** What Graph said about libraries a complete listing of their site left out. */
export interface UnlistedLibraryAnswers {
  /** Libraries that no longer exist. */
  readonly removed: ReadonlySet<string>;
  /** Libraries that exist although the listing leaves them out. */
  readonly unlisted: readonly string[];
  /** Why nothing is known about a library, by drive id. */
  readonly undecided: ReadonlyMap<string, string>;
}

/**
 * Reads each library the site's listing left out by its own id. Being left out is not proof of
 * deletion: Graph omits some libraries, and an app may see only part of a site. Acting on it alone
 * would hide live files behind a deletion, or restore them into another library (issue #1164).
 *
 * A cancelled run stops asking, and the libraries it did not reach are in none of the answers.
 */
export async function check_unlisted_libraries(
  connector: SharePointSiteConnector,
  site: DriveOwnerRef,
  drive_ids: Iterable<string>,
): Promise<UnlistedLibraryAnswers> {
  const removed = new Set<string>();
  const unlisted: string[] = [];
  const undecided = new Map<string, string>();
  for (const drive_id of drive_ids) {
    if (is_active_run_cancelled()) break;
    try {
      if (await connector.document_library_exists({ ...site, drive_id })) unlisted.push(drive_id);
      else removed.add(drive_id);
    } catch (err) {
      if (is_active_run_cancelled()) break;
      undecided.set(drive_id, err instanceof Error ? err.message : String(err));
    }
  }
  return { removed, unlisted, undecided };
}
