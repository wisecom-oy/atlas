import type { Manifest, ManifestEntry } from '@wisecom/atlas-types';
import { recorded_removals, type RemovalScope } from '@/services/shared/removed-object-runs';

/** One thing a manifest says about where a message is. */
export interface MessageSighting {
  /** The manifest's place in the chain, 0 for the newest. */
  readonly position: number;
  /** The folder it shows the message in; absent for a removal. */
  readonly folder_id?: string | undefined;
  /**
   * Set when the manifest does not hold the message there but says the folder's removal of it is
   * still to come, as a prune's baseline does.
   */
  readonly awaited?: boolean;
  /** Set when a baseline says the run it took the entry from did not save the folder's link. */
  readonly unfinished?: boolean;
  /** Set when the manifest records the message as removed. */
  readonly removal?: { readonly scope: RemovalScope };
}

/** A sighting and the message it is of, with the entry it comes from, if any. */
export interface ManifestSighting {
  readonly object_id: string;
  readonly entry?: ManifestEntry;
  readonly sighting: MessageSighting;
}

/**
 * Everything the manifest at `position` says about its messages, newest first for each message:
 * its entries win over its removals, and the later of two entries for one message is the newer.
 */
export function* sightings_in(manifest: Manifest, position: number): Generator<ManifestSighting> {
  const { unfinished_object_ids = [], awaited_removals = [] } = manifest.open_locations ?? {};
  const unfinished_ids = new Set(unfinished_object_ids);
  for (let i = manifest.entries.length - 1; i >= 0; i--) {
    const entry = manifest.entries[i]!;
    const { object_id, folder_id } = entry;
    const unfinished = unfinished_ids.has(object_id);
    yield { object_id, entry, sighting: { position, folder_id, unfinished } };
  }
  for (const { folder_id, object_ids } of awaited_removals) {
    for (const object_id of object_ids) {
      yield { object_id, sighting: { position, folder_id, awaited: true } };
    }
  }
  for (const { object_id, scope } of recorded_removals(manifest)) {
    yield { object_id, sighting: { position, removal: { scope } } };
  }
}
