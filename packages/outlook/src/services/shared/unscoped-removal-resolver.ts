import type { FolderReadHistory } from '@/services/shared/folder-read-history';
import type { MessageSighting } from '@/services/shared/message-sightings';
import { WHOLE_MAILBOX } from '@/services/shared/removed-object-runs';

/** The removals of one message that one manifest records without naming the folder. */
interface UnscopedRemovals {
  readonly position: number;
  readonly count: number;
}

/**
 * Works out, from the delta links of a chain, where one message had been and which folders
 * reported it gone, for manifests that did not record the latter (issue #1156).
 *
 * Each folder reports a message that left it once, in the first run that reads it on from the link
 * that knew the message. So a folder's report is outstanding from the run that shows the message
 * elsewhere until the folder's link next changes. `sightings` are everything the chain says about
 * the message, newest first.
 */
export class MessageLocationTrace {
  private readonly _proven = new Map<number, string[] | undefined>();

  constructor(
    private readonly _sightings: readonly MessageSighting[],
    private readonly _history: FolderReadHistory,
  ) {}

  /**
   * The folders whose removals a manifest recorded, or undefined when the links do not prove them.
   *
   * With a report outstanding from exactly as many read-on folders as there are removals, the
   * folder the chain last showed the message in reported nothing, so the message is still there.
   * That says nothing when a run in between may have dropped that folder's report.
   */
  removing_folders(removals: UnscopedRemovals): string[] | undefined {
    const { position, count } = removals;
    if (!this._proven.has(position)) {
      const all_folders = this._history.selected_at(position);
      const reporting = this.outstanding_removals(position + 1, all_folders).filter((folder_id) =>
        this._history.moved_at(position, folder_id),
      );
      const is_proven =
        reporting.length === count && !this.may_have_dropped_report(position + 1, all_folders);
      this._proven.set(position, is_proven ? reporting : undefined);
    }
    return this._proven.get(position);
  }

  /**
   * The folders the message had left whose report was still to come after the run at `newest`.
   * `all_folders` are the mailbox's folders: a run in between that read a folder on but selected
   * fewer may have dropped its report, as a filtered run does.
   */
  outstanding_removals(newest: number, all_folders: ReadonlySet<string> | undefined): string[] {
    const locations = this._sightings.filter((s) => s.position >= newest && !s.removal);
    const current = locations[0]?.folder_id;
    const outstanding = new Set<string>();
    locations.forEach(({ folder_id }, index) => {
      if (!folder_id || folder_id === current || outstanding.has(folder_id)) return;
      if (this.is_outstanding(locations, index, newest, all_folders)) outstanding.add(folder_id);
    });
    return [...outstanding];
  }

  /** Whether the folder at `index`, one the message is no longer in, has yet to report it gone. */
  private is_outstanding(
    locations: readonly MessageSighting[],
    index: number,
    newest: number,
    all_folders: ReadonlySet<string> | undefined,
  ): boolean {
    const { position, awaited, unfinished } = locations[index]!;
    const folder_id = locations[index]!.folder_id!;
    const next = locations.slice(0, index).findLast((s) => s.folder_id !== folder_id);
    if (next === undefined) return false;
    // Within one manifest, the run read this folder before the one it then found the message in.
    const left_at = next.position === position ? position - 1 : next.position;
    if (this._history.moved_between(newest, left_at, folder_id)) return false;
    if (awaited) return true;
    // Graph reports only messages the folder's saved link knew about.
    if (unfinished || !this._history.finished_at(position, folder_id)) return false;
    for (let between = left_at + 1; between < position; between++) {
      if (this.may_have_reported(folder_id, between, all_folders)) return false;
    }
    return true;
  }

  /** Whether a filtered run may have read on the folder the message was last shown in. */
  private may_have_dropped_report(
    newest: number,
    all_folders: ReadonlySet<string> | undefined,
  ): boolean {
    const current = this._sightings.find((s) => s.position >= newest && !s.removal);
    if (!current?.folder_id) return true;
    for (let position = newest; position < current.position; position++) {
      if (!this._history.moved_at(position, current.folder_id)) continue;
      if (!includes_all(this._history.selected_at(position), all_folders)) return true;
    }
    return false;
  }

  /** Whether the run at `position` may have received the folder's report of the message. */
  private may_have_reported(
    folder_id: string,
    position: number,
    all_folders: ReadonlySet<string> | undefined,
  ): boolean {
    if (!this._history.moved_at(position, folder_id)) return false;
    if (!includes_all(this._history.selected_at(position), all_folders)) return true;
    const removals = this._sightings.filter((s) => s.position === position && s.removal);
    if (removals.length === 0) return false;
    const scopes = removals.map((s) => s.removal!.scope);
    if (scopes.includes(folder_id) || scopes.includes(WHOLE_MAILBOX)) return true;
    const count = scopes.filter((scope) => scope === undefined).length;
    if (count === 0) return false;
    return this.removing_folders({ position, count })?.includes(folder_id) ?? true;
  }
}

function includes_all(
  selected: ReadonlySet<string> | undefined,
  all_folders: ReadonlySet<string> | undefined,
): boolean {
  if (!selected || !all_folders) return false;
  if (selected === all_folders) return true;
  for (const folder_id of all_folders) if (!selected.has(folder_id)) return false;
  return true;
}
