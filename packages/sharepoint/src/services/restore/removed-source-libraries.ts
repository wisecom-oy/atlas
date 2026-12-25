import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { DriveChainEntryRow } from '@wisecom/atlas-drive/shared/snapshot-chain/manifest-chain';
import type {
  DriveOwnerRef,
  SharePointDocumentLibrary,
  SharePointManifestEntry,
  SharePointSiteConnector,
} from '@wisecom/atlas-types';
import { check_unlisted_libraries } from '@/services/shared/removed-library-check';

/** The source site's libraries now, and the recorded ones that no longer exist. */
export interface SourceSiteLibraries {
  readonly libraries: SharePointDocumentLibrary[];
  /** Name each removed library had last, by drive id; undefined when none was recorded. */
  readonly removed_libraries: ReadonlyMap<string, string | undefined>;
}

/** The site's libraries now, and which of the recorded ones are gone. */
export interface RecordedLibraryCheck {
  readonly libraries: SharePointDocumentLibrary[];
  readonly removed: ReadonlySet<string>;
}

/**
 * Finds the recorded libraries the source site no longer has. A library counts as removed only when
 * a finished listing leaves it out and Graph confirms it is gone. After a failed listing or an
 * undecided answer the restore uses the recorded library, which is never the wrong one.
 */
export async function check_recorded_libraries(
  connector: SharePointSiteConnector,
  site: DriveOwnerRef,
  recorded_drive_ids: Iterable<string>,
): Promise<RecordedLibraryCheck> {
  let libraries: SharePointDocumentLibrary[];
  try {
    libraries = await connector.list_document_libraries(site);
  } catch (err) {
    if (!is_active_run_cancelled()) warn_unchecked(err instanceof Error ? err.message : err);
    return { libraries: [], removed: new Set() };
  }
  const listed = new Set(libraries.map((library) => library.drive_id));
  const recorded = new Set(recorded_drive_ids);
  const missing = [...recorded].filter((drive_id) => drive_id && !listed.has(drive_id));
  const { removed, undecided } = await check_unlisted_libraries(connector, site, missing);
  for (const [drive_id, reason] of undecided) warn_unchecked(`library ${drive_id}: ${reason}`);
  return { libraries, removed };
}

/** Checks the libraries of the selected entries, and names each removed one from the chain. */
export async function find_removed_source_libraries(
  connector: SharePointSiteConnector,
  site: DriveOwnerRef,
  selected: readonly SharePointManifestEntry[],
  chain: readonly DriveChainEntryRow[],
): Promise<SourceSiteLibraries> {
  const { libraries, removed } = await check_recorded_libraries(
    connector,
    site,
    selected.map((entry) => entry.drive_id),
  );
  return { libraries, removed_libraries: newest_library_names(chain, removed) };
}

function warn_unchecked(reason: unknown): void {
  logger.warn(
    `Could not check whether the recorded libraries still exist (${String(reason)}); ` +
      `restoring into them by their recorded ids`,
  );
}

/**
 * The library name on the newest entry of each of `drive_ids`. A renamed library leaves its old
 * name on every file that did not change since, so the name comes from the whole snapshot chain,
 * not from the selected files.
 */
function newest_library_names(
  chain: readonly DriveChainEntryRow[],
  drive_ids: ReadonlySet<string>,
): Map<string, string | undefined> {
  const newest = new Map<string, SharePointManifestEntry>();
  for (const { entry } of chain) {
    if (!drive_ids.has(entry.drive_id)) continue;
    const known = newest.get(entry.drive_id);
    if (!known || entry.backup_at > known.backup_at) newest.set(entry.drive_id, entry);
  }
  return new Map([...newest].map(([drive_id, entry]) => [drive_id, entry.library_name]));
}
