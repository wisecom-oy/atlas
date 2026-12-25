import type { SharePointManifestEntry } from '@wisecom/atlas-types';
import { resolve_entry_destination, type EntryRouting } from '@/services/restore/entry-routing';

/** Where a file goes, and what decides which of two files at one place is kept. */
export interface FilePlacement {
  readonly destination: string;
  readonly path: string;
  /** Whether the file comes from a removed library, so `destination` is not its own library. */
  readonly from_removed: boolean;
  readonly backup_at: string;
}

/**
 * The files whose place another file also goes to. The file of the library that still exists wins;
 * between two removed libraries the newest entry does.
 */
export function find_superseded_placements<File>(
  files: Iterable<readonly [File, FilePlacement]>,
): Set<File> {
  const superseded = new Set<File>();
  const winners = new Map<string, readonly [File, FilePlacement]>();
  for (const placed of files) {
    const [file, { destination, path }] = placed;
    const key = `${destination}:${path}`.normalize('NFC').toLowerCase();
    const holder = winners.get(key);
    const replaces = holder === undefined || takes_precedence(placed[1], holder[1]);
    if (replaces) winners.set(key, placed);
    if (holder !== undefined) superseded.add(replaces ? holder[0] : file);
  }
  return superseded;
}

/** Whether `file` is the one to restore where both it and `holder` belong. */
function takes_precedence(file: FilePlacement, holder: FilePlacement): boolean {
  if (!holder.from_removed) return false;
  return !file.from_removed || file.backup_at > holder.backup_at;
}

/**
 * The files of removed libraries whose path a file of the library created again also holds.
 *
 * A snapshot taken before Atlas recorded removed libraries lists both as live. With `replace` both
 * go to one path, and the older content would land over the newer one (issue #1164).
 */
export function find_superseded_files(
  files: readonly SharePointManifestEntry[],
  routing: EntryRouting,
  errors: string[],
): ReadonlySet<SharePointManifestEntry> {
  if (routing.removed_libraries.size === 0) return new Set();
  const placed: [SharePointManifestEntry, FilePlacement][] = [];
  for (const file of files) {
    const destination = file.drive_id && resolve_entry_destination(file, routing, errors);
    if (!destination) continue;
    const { parent_path, file_name, backup_at } = file;
    const from_removed = file.drive_id !== destination;
    placed.push([
      file,
      { destination, path: `${parent_path}/${file_name}`, from_removed, backup_at },
    ]);
  }
  return find_superseded_placements(placed);
}
