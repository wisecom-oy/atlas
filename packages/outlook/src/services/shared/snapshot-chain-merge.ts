import type { Manifest, ManifestEntry, OpenMessageLocations } from '@wisecom/atlas-types';
import { FolderReadHistory } from '@/services/shared/folder-read-history';
import { recorded_removals, WHOLE_MAILBOX } from '@/services/shared/removed-object-runs';
import { sightings_in, type MessageSighting } from '@/services/shared/message-sightings';
import { MessageLocationTrace } from '@/services/shared/unscoped-removal-resolver';

/** A message's newest entry, and the oldest position it is in the same folder without a break. */
interface LocatedMessage {
  entry: ManifestEntry;
  readonly position: number;
  oldest_position: number;
}

/** A live message's newest entry and where it comes from. */
export interface LocatedEntry {
  readonly entry: ManifestEntry;
  /** 0 for the newest manifest added. */
  readonly position: number;
}

/** The removals of one message in manifests newer than the one that holds it. */
interface NewerRemovals {
  from_mailbox: boolean;
  readonly from_folders: Set<string>;
  /** Removals recorded without their folder, one item per manifest. */
  readonly unscoped: { readonly position: number; count: number }[];
}

/**
 * Merges a mailbox's snapshot chain, added newest first, into the messages the newest snapshot
 * holds. Restore, save, verify, read and the prune's fold all use it, so they cannot disagree.
 *
 * A message is in one folder at a time, so its newest entry says where it is, and an older entry
 * never comes back. That entry is hidden by a newer removal from its own folder or from the whole
 * mailbox. A removal from another folder is the other half of a move: a run that did not finish
 * every folder records the new location but withholds the removal, and a later run records it alone
 * (issue #1156). A manifest's own entries win over its own removals, and the last of several
 * entries for one message is the newest.
 *
 * Any removal hides an entry whose folder is unknown, or whose run did not save the folder's link.
 * Removals are recorded by complete runs only, and a complete run would have listed such a message
 * again if it were still there.
 *
 * A removal recorded without its folder, as every manifest before #1156 does, hides the message
 * unless `MessageLocationTrace` proves it came from elsewhere (issues #512, #531).
 */
export class SnapshotChainMerge {
  private readonly _history = new FolderReadHistory();
  private readonly _located = new Map<string, LocatedMessage>();
  private readonly _removals = new Map<string, NewerRemovals>();
  /** What the chain says about a message from the first thing other than its current folder on. */
  private readonly _sightings = new Map<string, MessageSighting[]>();
  private readonly _unfinished_ids = new Set<string>();
  private _has_baseline = false;

  /**
   * Adds the next older manifest. One older than a baseline is still there only because Object Lock
   * retained it. The baseline covers all it holds, and the runs between are gone, so it is skipped.
   */
  add(manifest: Manifest): void {
    if (this._has_baseline) return;
    this._has_baseline = manifest.open_locations !== undefined;
    const position = this._history.add(manifest);
    this.locate_new_messages(manifest, position);
    this.note_older_sightings(manifest, position);
    this.add_removals(manifest, position);
  }

  /**
   * Reads an older manifest only for the folders its messages were in. For a merge over a date
   * range: a manifest before the range contributes no message, but can show that one was moved.
   */
  add_location_history(manifest: Manifest): void {
    if (this._has_baseline) return;
    this._has_baseline = manifest.open_locations !== undefined;
    this.note_older_sightings(manifest, this._history.add(manifest));
  }

  /** The live messages with the manifest that locates each, by its place in the added order. */
  *located_entries(): Generator<LocatedEntry> {
    for (const message of this._located.values()) {
      if (this.is_live(message)) yield { entry: message.entry, position: message.position };
    }
  }

  /** The live messages, in the order they were first added. */
  entries(): ManifestEntry[] {
    return Array.from(this.located_entries(), ({ entry }) => entry);
  }

  /** The messages an added manifest holds and a newer one hides. */
  hidden_ids(): string[] {
    const hidden: string[] = [];
    for (const [object_id, message] of this._located) {
      if (!this.is_live(message)) hidden.push(object_id);
    }
    return hidden;
  }

  /**
   * What newer snapshots need from this chain about the live messages if it is replaced by one
   * manifest. `all_folders` are the folders any of its manifests selected.
   */
  open_locations(all_folders: ReadonlySet<string>): OpenMessageLocations {
    const unfinished_object_ids: string[] = [];
    for (const [object_id, message] of this._located) {
      if (!this.is_finished(message) && this.is_live(message)) {
        unfinished_object_ids.push(object_id);
      }
    }
    const awaited = new Map<string, string[]>();
    for (const [object_id, sightings] of this._sightings) {
      const message = this._located.get(object_id);
      if (message === undefined || !this.is_live(message)) continue;
      const trace = new MessageLocationTrace(sightings, this._history);
      for (const folder_id of trace.outstanding_removals(0, all_folders)) {
        const object_ids = awaited.get(folder_id);
        if (object_ids) object_ids.push(object_id);
        else awaited.set(folder_id, [object_id]);
      }
    }
    const awaited_removals = [...awaited].map(([folder_id, object_ids]) => ({
      folder_id,
      object_ids,
    }));
    return { unfinished_object_ids, awaited_removals };
  }

  private locate_new_messages(manifest: Manifest, position: number): void {
    const unfinished = new Set(manifest.open_locations?.unfinished_object_ids);
    for (const entry of manifest.entries) {
      const message = this._located.get(entry.object_id);
      if (message === undefined) {
        const located = { entry, position, oldest_position: position };
        this._located.set(entry.object_id, located);
        if (unfinished.has(entry.object_id)) this._unfinished_ids.add(entry.object_id);
      } else if (message.position === position) message.entry = entry;
    }
  }

  /** Notes where the manifest shows messages that a newer entry already locates. */
  private note_older_sightings(manifest: Manifest, position: number): void {
    for (const { object_id, entry, sighting } of sightings_in(manifest, position)) {
      const message = this._located.get(object_id);
      if (message === undefined || message.entry === entry) continue;
      this.note_sighting(object_id, message, sighting);
    }
  }

  private note_sighting(
    object_id: string,
    message: LocatedMessage,
    sighting: MessageSighting,
  ): void {
    const sightings = this._sightings.get(object_id);
    if (sightings) {
      sightings.push(sighting);
      return;
    }
    const { folder_id } = message.entry;
    if (!sighting.removal && sighting.folder_id === folder_id) {
      message.oldest_position = sighting.position;
      return;
    }
    this._sightings.set(object_id, [{ position: message.oldest_position, folder_id }, sighting]);
  }

  /** Records a manifest's removals of messages that only older manifests can hold. */
  private add_removals(manifest: Manifest, position: number): void {
    for (const { object_id, scope } of recorded_removals(manifest)) {
      if (this._located.has(object_id)) continue;
      const removals = this.removals_of(object_id);
      if (scope === WHOLE_MAILBOX) removals.from_mailbox = true;
      else if (scope !== undefined) removals.from_folders.add(scope);
      else {
        const last = removals.unscoped.at(-1);
        if (last?.position === position) last.count++;
        else removals.unscoped.push({ position, count: 1 });
      }
    }
  }

  private removals_of(object_id: string): NewerRemovals {
    let removals = this._removals.get(object_id);
    if (removals === undefined) {
      removals = { from_mailbox: false, from_folders: new Set(), unscoped: [] };
      this._removals.set(object_id, removals);
    }
    return removals;
  }

  private is_live(message: LocatedMessage): boolean {
    const { object_id, folder_id } = message.entry;
    const removals = this._removals.get(object_id);
    if (removals === undefined) return true;
    if (removals.from_mailbox || !folder_id || removals.from_folders.has(folder_id)) return false;
    if (!this.is_finished(message)) return false;
    if (removals.unscoped.length === 0) return true;
    const trace = new MessageLocationTrace(this._sightings.get(object_id) ?? [], this._history);
    return removals.unscoped.every((removal) => trace.removing_folders(removal) !== undefined);
  }

  private is_finished({ entry, position }: LocatedMessage): boolean {
    if (this._unfinished_ids.has(entry.object_id)) return false;
    return !entry.folder_id || this._history.finished_at(position, entry.folder_id);
  }
}
