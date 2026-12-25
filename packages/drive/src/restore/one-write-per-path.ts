import type { DriveVersionPlacement, DriveVersionRestoreOptions } from '@wisecom/atlas-types';
import type { DriveFileVersionIndexView, DriveFileVersionRecord } from '@/drive-ports';
import type { RoutedVersion, VersionRouting } from '@/restore/version-routing';
import { drive_path_key } from '@/shared/manifest-entries/drive-path-key';
import { join_drive_path } from '@/shared/manifest-entries/logical-path';
import { find_occupant_at, type PathClaimant } from '@/versioning/path-occupant';
import { build_restored_file_name, split_parent_path } from '@/versioning/version-placement';

/** The place a file is written to. */
export interface WriteDestination {
  readonly drive_id: string;
  readonly path: string;
}

/** Files that would be written to one path, and the one that is; none when it cannot be told. */
export interface PathContest<File> {
  readonly winner: File | undefined;
  readonly losers: readonly File[];
}

/** Every path that several files would be written to, settled by `pick_winner`. */
export function settle_contested_paths<File>(
  placed: Iterable<readonly [File, WriteDestination]>,
  pick_winner: (contenders: readonly File[]) => File | undefined,
): PathContest<File>[] {
  const files_by_path = new Map<string, File[]>();
  for (const [file, { drive_id, path }] of placed) {
    const key = drive_path_key(drive_id, path);
    const files = files_by_path.get(key);
    if (files) files.push(file);
    else files_by_path.set(key, [file]);
  }
  return [...files_by_path.values()]
    .filter((files) => files.length > 1)
    .map((files) => {
      const winner = pick_winner(files);
      return { winner, losers: files.filter((file) => file !== winner) };
    });
}

/**
 * Leaves one version for each path that several routed versions would be written to, and names the
 * others in `errors` (issue #1226). The file that was at the path at the cutoff stays, but a file
 * of the drive itself always goes before one that was routed there from a deleted library.
 */
export function keep_one_version_per_path(
  routing: VersionRouting,
  indexes: readonly DriveFileVersionIndexView[],
  options: DriveVersionRestoreOptions,
): VersionRouting {
  const placement = options.placement ?? 'copy';
  const contests = settle_contested_paths(
    routing.routed.map((version) => [version, write_destination(version, placement)] as const),
    (contenders) => {
      const own = contenders.filter((version) => !is_rerouted(version));
      const candidates = own.length > 0 ? own : contenders;
      const occupant = find_occupant_at(with_history(candidates, indexes), options.before);
      // A copy replaces nothing, so any fixed choice is better than writing none of them.
      return occupant?.routed ?? (placement === 'copy' ? lowest_file_id(candidates) : undefined);
    },
  );
  if (contests.length === 0) return routing;

  const dropped = new Set(contests.flatMap(({ losers }) => losers));
  return {
    routed: routing.routed.filter((version) => !dropped.has(version)),
    files_skipped: routing.files_skipped + dropped.size,
    errors: [
      ...routing.errors,
      ...contests.flatMap((contest) =>
        contest.losers.map((loser) => describe_loser(loser, contest, placement)),
      ),
    ],
  };
}

function write_destination(
  { drive_id, version, original_path }: RoutedVersion,
  placement: DriveVersionPlacement,
): WriteDestination {
  const { parent_path } = split_parent_path(original_path);
  return {
    drive_id,
    path: join_drive_path(parent_path, build_restored_file_name(version, placement)),
  };
}

/** Whether the version goes to another drive than the one it was backed up from. */
function is_rerouted({ drive_id, version }: RoutedVersion): boolean {
  return drive_id !== version.drive_id;
}

/** Joins each version to all rows of its file, which say when the file was at the path. */
function with_history(
  candidates: readonly RoutedVersion[],
  indexes: readonly DriveFileVersionIndexView[],
): (PathClaimant & { readonly routed: RoutedVersion })[] {
  const wanted = new Set(candidates.map(({ file_id }) => file_id));
  const rows_by_file = new Map<string, readonly DriveFileVersionRecord[]>(
    indexes.filter(({ file_id }) => wanted.has(file_id)).map((idx) => [idx.file_id, idx.versions]),
  );
  return candidates.map((routed) => ({
    version: routed.version,
    history: rows_by_file.get(routed.file_id) ?? [routed.version],
    routed,
  }));
}

function lowest_file_id(candidates: readonly RoutedVersion[]): RoutedVersion | undefined {
  return [...candidates].sort((a, b) => (a.file_id < b.file_id ? -1 : 1))[0];
}

/** Why a version was left out, and how to restore it all the same. */
function describe_loser(
  loser: RoutedVersion,
  { winner, losers }: PathContest<RoutedVersion>,
  placement: DriveVersionPlacement,
): string {
  const source = is_rerouted(loser) ? ` from deleted library ${loser.version.drive_id}` : '';
  const skipped = `${loser.original_path}: skipped file ${loser.file_id}${source}, because`;
  if (winner === undefined) {
    const others = losers.filter((file) => file !== loser).map(({ file_id }) => file_id);
    return (
      `${skipped} the backup does not show whether it or ${others.sort().join(', ')} was at this ` +
      `path at the cutoff. Restore a copy instead, or name the file to restore by its ID`
    );
  }
  if (placement === 'copy') {
    return (
      `${skipped} its copy would get the same name as the copy of another selected file, ` +
      `${winner.file_id}. Rename that copy, then restore this file by its ID`
    );
  }
  return (
    `${skipped} another selected file, ${winner.file_id}, is restored to the same path. ` +
    `Restore a copy instead, or name this file by its ID to overwrite`
  );
}
