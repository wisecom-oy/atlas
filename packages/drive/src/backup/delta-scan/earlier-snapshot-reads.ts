import type { ReadableManifestListing } from '@wisecom/atlas-types';

/** Reads the owner's earlier snapshots from storage at most once, for every step that needs them. */
export function read_earlier_snapshots_once<M>(
  list_snapshots: () => Promise<ReadableManifestListing<M>>,
): () => Promise<ReadableManifestListing<M>> {
  let listing: Promise<ReadableManifestListing<M>> | undefined;
  return () => (listing ??= list_snapshots());
}
