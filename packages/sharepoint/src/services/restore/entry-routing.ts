import type { SharePointDocumentLibrary, SharePointManifestEntry } from '@wisecom/atlas-types';
import {
  describe_removed_library,
  describe_unresolved_destination,
  resolve_destination_library,
} from '@/services/restore/restore-target';

/** Per-run state deciding which library each entry is written to. */
export interface EntryRouting {
  readonly cross_site: boolean;
  readonly target_libraries: readonly SharePointDocumentLibrary[];
  readonly single_source_library: boolean;
  /**
   * Libraries that no longer exist in the source site, with the name each had last. Their entries
   * go to the library that carries that name now.
   */
  readonly removed_libraries: ReadonlyMap<string, string | undefined>;
  /** Memoised destination per source library id; undefined means unresolvable. */
  readonly destination_by_source_drive: Map<string, string | undefined>;
}

/**
 * Destination drive for one entry, or undefined when it cannot be placed. Resolution is memoised
 * per source library, so an unresolvable library is reported once rather than once per file it
 * holds.
 */
export function resolve_entry_destination(
  entry: SharePointManifestEntry,
  routing: EntryRouting,
  errors: string[],
): string | undefined {
  const { cross_site, removed_libraries, destination_by_source_drive } = routing;
  if (!cross_site) {
    if (!entry.drive_id) {
      errors.push(`${entry.file_name}: manifest entry records no library; skipped`);
    }
    if (!removed_libraries.has(entry.drive_id)) return entry.drive_id;
  }

  if (destination_by_source_drive.has(entry.drive_id)) {
    return destination_by_source_drive.get(entry.drive_id);
  }

  const destination = cross_site
    ? resolve_cross_site_destination(entry, routing, errors)
    : resolve_recreated_library(entry.drive_id, routing, errors);
  destination_by_source_drive.set(entry.drive_id, destination);
  return destination;
}

/** The target site's library for an entry of another site, or undefined with the reason recorded. */
function resolve_cross_site_destination(
  entry: SharePointManifestEntry,
  routing: EntryRouting,
  errors: string[],
): string | undefined {
  const { target_libraries, single_source_library } = routing;
  const destination = resolve_destination_library(
    entry.library_name,
    target_libraries,
    single_source_library,
  )?.drive_id;
  if (!destination) {
    errors.push(
      describe_unresolved_destination(entry.library_name, target_libraries, single_source_library),
    );
  }
  return destination;
}

/**
 * The library that replaced a removed one in the same site, or undefined with the reason recorded.
 *
 * Only a library of the same name counts. A site's only remaining library is no stand-in here, as
 * it is across sites: it is a different library of the same site, with files of its own.
 */
function resolve_recreated_library(
  drive_id: string,
  routing: EntryRouting,
  errors: string[],
): string | undefined {
  const { target_libraries, removed_libraries } = routing;
  const last_name = removed_libraries.get(drive_id);
  const destination = resolve_destination_library(last_name, target_libraries, false)?.drive_id;
  if (!destination) errors.push(describe_removed_library(drive_id, last_name, target_libraries));
  return destination;
}
