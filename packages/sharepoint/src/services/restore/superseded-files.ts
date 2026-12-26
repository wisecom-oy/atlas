import {
  settle_contested_paths,
  type WriteDestination,
} from '@wisecom/atlas-drive/restore/one-write-per-path';
import { join_drive_path } from '@wisecom/atlas-drive/shared/manifest-entries/logical-path';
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
  if (routing.removed_libraries.size === 0) return new Set();
  const placed = new Map<SharePointManifestEntry, WriteDestination>();
  for (const file of files) {
    const drive_id = file.drive_id && resolve_entry_destination(file, routing, errors);
    if (!drive_id) continue;
    placed.set(file, { drive_id, path: join_drive_path(file.parent_path, file.file_name) });
  }
  const from_removed = (file: SharePointManifestEntry): boolean =>
    file.drive_id !== placed.get(file)?.drive_id;
  const contests = settle_contested_paths(placed, (contenders) =>
    contenders.reduce((holder, file) => {
      if (!from_removed(holder)) return holder;
      return !from_removed(file) || file.backup_at > holder.backup_at ? file : holder;
    }),
  );
  return new Set(contests.flatMap(({ losers }) => losers));
}
