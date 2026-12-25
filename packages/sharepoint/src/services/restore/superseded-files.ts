import type { SharePointManifestEntry } from '@wisecom/atlas-types';
import { resolve_entry_destination, type EntryRouting } from '@/services/restore/entry-routing';

/**
 * The files of removed libraries whose path a file of the library created again also holds.
 *
 * A snapshot taken before Atlas recorded removed libraries lists both as live. With `replace` both
 * go to one path, and the older content would land over the newer one (issue #1164). The file of
 * the library that still exists wins; between two removed libraries the newest entry does.
 */
export function find_superseded_files(
  files: readonly SharePointManifestEntry[],
  routing: EntryRouting,
  errors: string[],
): ReadonlySet<SharePointManifestEntry> {
  const superseded = new Set<SharePointManifestEntry>();
  if (routing.removed_libraries.size === 0) return superseded;
  const winners = new Map<string, SharePointManifestEntry>();
  for (const file of files) {
    const destination = file.drive_id && resolve_entry_destination(file, routing, errors);
    if (!destination) continue;
    const place = `${destination}:${file.parent_path}/${file.file_name}`.normalize('NFC');
    const key = place.toLowerCase();
    const holder = winners.get(key);
    const replaces = holder === undefined || takes_precedence(file, holder, destination);
    if (replaces) winners.set(key, file);
    if (holder !== undefined) superseded.add(replaces ? holder : file);
  }
  return superseded;
}

/** Whether `file` is the one to restore where both it and `holder` belong. */
function takes_precedence(
  file: SharePointManifestEntry,
  holder: SharePointManifestEntry,
  destination: string,
): boolean {
  if (holder.drive_id === destination) return false;
  return file.drive_id === destination || file.backup_at > holder.backup_at;
}
