import { visit_chain_manifests } from '@wisecom/atlas-core/services/shared/snapshot-manifests/chain-manifest-reads';
import {
  UnreadableObjectsError,
  type SharePointChangeType,
  type SharePointManifestEntry,
  type SharePointManifestRepository,
  type TenantContext,
} from '@wisecom/atlas-types';

/**
 * Entries a backup may have copied from the file's earlier entry, its library name included: a
 * file that moved along with its folder, and one a full read or a removed library left out.
 */
const COPIED_CHANGE_TYPES: ReadonlySet<SharePointChangeType> = new Set([
  'deleted',
  'moved',
  'renamed',
  'moved_and_renamed',
]);

/**
 * Finds the name each of `drive_ids` was last recorded under. Entries are added newest first.
 *
 * A renamed library leaves its old name on every file that did not change since, and a copied entry
 * repeats that name under a new time. So a copied entry counts only when its name differs from the
 * file's earlier entry, which means the backup read it from the library.
 */
export class LastLibraryNames {
  private readonly _newest = new Map<string, { readonly name: string; readonly at: string }>();
  private readonly _copied = new Map<string, SharePointManifestEntry>();

  constructor(private readonly _drive_ids: ReadonlySet<string>) {}

  /** Adds an entry that is older than every entry of the same file added before it. */
  add(entry: SharePointManifestEntry): void {
    if (!this._drive_ids.has(entry.drive_id)) return;
    const newer = this._copied.get(entry.file_id);
    if (newer && newer.library_name !== entry.library_name) this.record(newer);
    if (COPIED_CHANGE_TYPES.has(entry.change_type)) {
      this._copied.set(entry.file_id, entry);
      return;
    }
    this._copied.delete(entry.file_id);
    this.record(entry);
  }

  /**
   * The library's last recorded name. When the snapshots that hold the earlier entries are gone,
   * only copied ones are left, and they name the library only when they all agree.
   */
  name_of(drive_id: string): string | undefined {
    const recorded = this._newest.get(drive_id)?.name;
    if (recorded !== undefined) return recorded;
    const names = new Set<string>();
    for (const entry of this._copied.values()) {
      if (entry.drive_id === drive_id && entry.library_name) names.add(entry.library_name);
    }
    return names.size === 1 ? [...names][0] : undefined;
  }

  private record({ drive_id, library_name, backup_at }: SharePointManifestEntry): void {
    if (!library_name) return;
    const known = this._newest.get(drive_id);
    if (known && known.at >= backup_at) return;
    this._newest.set(drive_id, { name: library_name, at: backup_at });
  }
}

/**
 * Reads the last recorded name of each library from all the site's snapshots. Version index rows
 * carry no library name.
 *
 * @throws UnreadableObjectsError when a manifest is damaged, because it may hold a newer name.
 */
export async function read_last_library_names(
  manifests: SharePointManifestRepository,
  ctx: TenantContext,
  site_id: string,
  drive_ids: ReadonlySet<string>,
): Promise<LastLibraryNames> {
  const { summaries, unreadable_keys } = await manifests.list_snapshot_summaries(ctx, site_id);
  const names = new LastLibraryNames(drive_ids);
  const { refused_keys } = await visit_chain_manifests(
    summaries,
    (key) => manifests.read_manifest_at(ctx, key),
    (manifest) => {
      for (const entry of manifest.entries) names.add(entry);
    },
  );
  const damaged = [...unreadable_keys, ...refused_keys];
  if (damaged.length === 0) return names;
  throw new UnreadableObjectsError(
    'Library names cannot be read while snapshot manifests are damaged or missing',
    damaged,
  );
}
