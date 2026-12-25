import type { Manifest } from '@wisecom/atlas-types';
import { excluded_a_mail_destination } from '@/services/shared/folder-exclusion';

type DeltaLinks = Readonly<Record<string, string>>;

/** The folders one run selected, when its manifest records them and left out none that holds mail. */
type SelectedFolders = ReadonlySet<string> | undefined;

/**
 * How far each folder's delta had been read at every manifest of a chain, added newest first. A
 * manifest's position is its place in that order, 0 for the newest.
 *
 * Only the positions at which a folder's link changed are kept, not the links, which are long and
 * repeat in every manifest.
 */
export class FolderReadHistory {
  private readonly _moves = new Map<string, Set<number>>();
  private readonly _selected: SelectedFolders[] = [];
  private readonly _unfinished: (ReadonlySet<string> | undefined)[] = [];
  private _oldest_links: DeltaLinks = {};

  /** Adds the next older manifest and returns its position. */
  add(manifest: Manifest): number {
    const position = this._selected.length;
    const links = manifest.delta_links ?? {};
    for (const [folder_id, link] of Object.entries(this._oldest_links)) {
      if (links[folder_id] !== link) this.note_move(folder_id, position - 1);
    }
    this._oldest_links = links;
    this._selected.push(selected_folders(manifest, this._selected.at(-1)));
    this._unfinished.push(
      manifest.unfinished_folder_ids && new Set(manifest.unfinished_folder_ids),
    );
    return position;
  }

  /** The folders the run at `position` selected; undefined when unknown or not every mail folder. */
  selected_at(position: number): SelectedFolders {
    return this._selected[position];
  }

  /** Whether the folder's saved link changed with the run at `position`: it was read on and saved. */
  moved_at(position: number, folder_id: string): boolean {
    if (position === this._selected.length - 1) return this._oldest_links[folder_id] !== undefined;
    return this._moves.get(folder_id)?.has(position) ?? false;
  }

  /** Whether the folder's link changed with a run from `newest` to `oldest`, both included. */
  moved_between(newest: number, oldest: number, folder_id: string): boolean {
    for (let position = newest; position <= oldest; position++) {
      if (this.moved_at(position, folder_id)) return true;
    }
    return false;
  }

  /**
   * Whether the run at `position` saved the link that covers the entries it recorded in the folder.
   * A manifest from before the field shows it by the link, which changes when a listed change does.
   */
  finished_at(position: number, folder_id: string): boolean {
    const unfinished = this._unfinished[position];
    return unfinished ? !unfinished.has(folder_id) : this.moved_at(position, folder_id);
  }

  private note_move(folder_id: string, position: number): void {
    const moves = this._moves.get(folder_id);
    if (moves) moves.add(position);
    else this._moves.set(folder_id, new Set([position]));
  }
}

/** The manifest's folder IDs, or `newer` itself when they are the same, so one set is shared. */
function selected_folders(manifest: Manifest, newer: SelectedFolders): SelectedFolders {
  if (!manifest.folders || excluded_a_mail_destination(manifest.excluded_folders ?? [])) {
    return undefined;
  }
  const ids = manifest.folders.map((folder) => folder.folder_id);
  if (newer?.size === ids.length && ids.every((id) => newer.has(id))) return newer;
  return new Set(ids);
}
