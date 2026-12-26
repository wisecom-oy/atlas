import type { Manifest, OutlookSnapshotIdSets } from '@wisecom/atlas-types';
import { id_sets_of_manifest } from '@/services/catalog/snapshot-id-sets';
import { FolderReadHistory } from '@/services/shared/folder-read-history';
import {
  recorded_removals,
  records_placement,
  type RecordedRemoval,
} from '@/services/shared/removed-object-runs';
import { sightings_in, type MessageSighting } from '@/services/shared/message-sightings';
import { MessageLocationTrace } from '@/services/shared/unscoped-removal-resolver';

/** One manifest of the chain whose ID sets are still to be built. */
interface PendingManifest {
  readonly key: string;
  readonly position: number;
  /** The manifest without what `placement_of_manifest` does not read, so entries can be freed. */
  readonly manifest: Manifest;
}

/**
 * Builds the ID sets of manifests written before they recorded folders (issue #1156), from a chain
 * added newest first. What such a manifest left out follows from the older ones, so the sets are
 * complete only once the whole chain has been added.
 *
 * Only the IDs and folders of the manifests are kept until then, never the entries.
 */
export class LegacyIdSetBuilder {
  private readonly _history = new FolderReadHistory();
  private readonly _pending: PendingManifest[] = [];
  private readonly _baseline_positions: number[] = [];
  /** Where the chain shows each message that a manifest removed without naming the folder. */
  private readonly _sightings = new Map<string, MessageSighting[]>();

  /** Adds the next older manifest, stored at `key`. */
  add(key: string, manifest: Manifest): void {
    const position = this._history.add(manifest);
    if (manifest.open_locations !== undefined) this._baseline_positions.push(position);
    for (const { object_id, sighting } of sightings_in(manifest, position)) {
      if (sighting.removal && sighting.removal.scope === undefined) this.watch(object_id);
      this._sightings.get(object_id)?.push(sighting);
    }
    if (records_placement(manifest)) return;
    this._pending.push({ key, position, manifest: with_bare_entries(manifest) });
  }

  /** The ID sets of every added manifest that did not record folders, by its key. */
  result(): Map<string, OutlookSnapshotIdSets> {
    return new Map(
      this._pending.map(({ key, position, manifest }) => [
        key,
        id_sets_of_manifest(manifest, {
          removals: this.resolved_removals(manifest, position),
          is_finished: (folder_id) => this._history.finished_at(position, folder_id),
        }),
      ]),
    );
  }

  private watch(object_id: string): void {
    if (!this._sightings.has(object_id)) this._sightings.set(object_id, []);
  }

  /** The manifest's removals, each with the folder it is proven to come from. */
  private resolved_removals(manifest: Manifest, position: number): RecordedRemoval[] {
    // A baseline covers what Object Lock retained behind it, as `SnapshotChainMerge.add` says.
    const oldest = this._baseline_positions.find((baseline) => baseline > position) ?? Infinity;
    const counts = new Map<string, number>();
    for (const { object_id } of recorded_removals(manifest)) {
      counts.set(object_id, (counts.get(object_id) ?? 0) + 1);
    }
    return [...counts].flatMap(([object_id, count]) => {
      const older = (this._sightings.get(object_id) ?? []).filter(
        (sighting) => sighting.position > position && sighting.position <= oldest,
      );
      const folder_ids = new MessageLocationTrace(older, this._history).removing_folders({
        position,
        count,
      });
      return (folder_ids ?? [undefined]).map((scope) => ({ object_id, scope }));
    });
  }
}

function with_bare_entries(manifest: Manifest): Manifest {
  return {
    ...manifest,
    delta_links: {},
    entries: manifest.entries.map(({ object_id, folder_id }) => ({
      object_id,
      storage_key: '',
      checksum: '',
      size_bytes: 0,
      ...(folder_id !== undefined && { folder_id }),
    })),
  };
}
