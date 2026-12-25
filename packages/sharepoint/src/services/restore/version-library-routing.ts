import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  route_to_recorded_drives,
  type RoutedVersion,
  type VersionRouting,
} from '@wisecom/atlas-drive/restore/version-routing';
import {
  build_restored_file_name,
  split_parent_path,
} from '@wisecom/atlas-drive/versioning/version-placement';
import type { SelectedVersion } from '@wisecom/atlas-drive/versioning/version-selection';
import {
  UnreadableContentError,
  type DriveOwnerRef,
  type DriveVersionRestoreOptions,
  type SharePointDocumentLibrary,
  type SharePointManifestRepository,
  type SharePointSiteConnector,
  type TenantContext,
} from '@wisecom/atlas-types';
import {
  read_last_library_names,
  type LastLibraryNames,
} from '@/services/restore/last-library-names';
import { check_recorded_libraries } from '@/services/restore/removed-source-libraries';
import {
  describe_removed_library,
  resolve_destination_library,
} from '@/services/restore/restore-target';
import { find_superseded_placements } from '@/services/restore/superseded-files';

/** The site a version restore writes to, and where its library names are recorded. */
export interface VersionRoutingSource {
  readonly connector: SharePointSiteConnector;
  readonly manifests: SharePointManifestRepository;
  readonly ctx: TenantContext;
  readonly site: DriveOwnerRef;
}

/** The library that now carries a removed library's name. */
interface ReplacementLibrary {
  readonly drive_id: string;
  readonly name: string;
}

const OTHER_SITE_REMEDY =
  'restore a snapshot into another site with atlas sharepoint restore --target-site';

/**
 * Sends each version to the library its row records, or, when that library no longer exists, to
 * the one that carries its last recorded name (issue #1210). Without exactly one such library the
 * versions are skipped with one error for the library.
 *
 * Costs one library listing, and a request for each recorded library the listing leaves out.
 */
export async function route_versions_to_libraries(
  source: VersionRoutingSource,
  selected: readonly SelectedVersion[],
  options: DriveVersionRestoreOptions,
): Promise<VersionRouting> {
  if (selected.length === 0) return route_to_recorded_drives(selected);
  const { libraries, removed } = await check_recorded_libraries(
    source.connector,
    source.site,
    selected.map(({ version }) => version.drive_id),
  );
  if (removed.size === 0) return route_to_recorded_drives(selected);

  const errors: string[] = [];
  const replacements = await find_replacements(source, removed, libraries, errors);
  const placed: RoutedVersion[] = [];
  for (const candidate of selected) {
    const { drive_id } = candidate.version;
    const replacement = replacements.get(drive_id);
    if (replacement) placed.push(route_to_replacement(candidate, replacement, options));
    else if (!removed.has(drive_id)) placed.push({ ...candidate, drive_id });
  }
  const routed = drop_superseded_versions(placed, options, errors);
  return { routed, files_skipped: selected.length - routed.length, errors };
}

/** The replacement of each removed library that has one; `errors` gets the reason for the rest. */
async function find_replacements(
  source: VersionRoutingSource,
  removed: ReadonlySet<string>,
  libraries: readonly SharePointDocumentLibrary[],
  errors: string[],
): Promise<ReadonlyMap<string, ReplacementLibrary>> {
  const replacements = new Map<string, ReplacementLibrary>();
  const { manifests, ctx, site } = source;
  let names: LastLibraryNames;
  try {
    names = await read_last_library_names(manifests, ctx, site.owner_id, removed);
  } catch (err) {
    if (!(err instanceof UnreadableContentError)) throw err;
    for (const drive_id of removed) {
      errors.push(
        `Library ${drive_id} no longer exists in the site, and its files were skipped because ` +
          `its name is not known. ${err.message}`,
      );
    }
    return replacements;
  }
  for (const drive_id of removed) {
    const name = names.name_of(drive_id);
    // Never the site's only library under another name: that one has files of its own.
    const library = resolve_destination_library(name, libraries, false);
    if (name === undefined || library === undefined) {
      errors.push(describe_removed_library(drive_id, name, libraries, OTHER_SITE_REMEDY));
      continue;
    }
    replacements.set(drive_id, { drive_id: library.drive_id, name });
    logger.info(
      `Library "${name}" (${drive_id}) no longer exists; restoring its versions into the ` +
        `library that has its name now`,
    );
  }
  return replacements;
}

/**
 * Sends a version of a removed library to its replacement. In place, it may overwrite a file there
 * only when the operator named this file by its id: a path or a cutoff does not say which of the
 * two libraries' files was meant, and the current one is usually the newer.
 */
function route_to_replacement(
  candidate: SelectedVersion,
  { drive_id, name }: ReplacementLibrary,
  options: DriveVersionRestoreOptions,
): RoutedVersion {
  const chosen_by_id = options.file_ref?.trim().toLowerCase() === candidate.file_id.toLowerCase();
  if (options.placement !== 'in-place' || chosen_by_id) return { ...candidate, drive_id };
  return {
    ...candidate,
    drive_id,
    occupied_error:
      `the current library "${name}" already has a file at this path, and the version from the ` +
      `deleted library of that name did not overwrite it. Restore a copy instead, or name the ` +
      `deleted file by its ID ${candidate.file_id} to overwrite`,
  };
}

/**
 * Leaves out versions of removed libraries that would be written to the same place as another
 * selected version. The current library's own versions always stay.
 */
function drop_superseded_versions(
  placed: readonly RoutedVersion[],
  options: DriveVersionRestoreOptions,
  errors: string[],
): RoutedVersion[] {
  const placement = options.placement ?? 'copy';
  const superseded = find_superseded_placements(
    placed.map((candidate) => {
      const { version, original_path, drive_id } = candidate;
      const { parent_path } = split_parent_path(original_path);
      return [
        candidate,
        {
          destination: drive_id,
          path: `${parent_path}/${build_restored_file_name(version, placement)}`,
          from_removed: drive_id !== version.drive_id,
          backup_at: version.backup_at,
        },
      ];
    }),
  );
  return placed.filter((candidate) => {
    const { version, original_path, drive_id } = candidate;
    if (drive_id === version.drive_id || !superseded.has(candidate)) return true;
    errors.push(
      `${original_path}: skipped the version from deleted library ${version.drive_id}, because ` +
        `another selected file is restored to the same path`,
    );
    return false;
  });
}
