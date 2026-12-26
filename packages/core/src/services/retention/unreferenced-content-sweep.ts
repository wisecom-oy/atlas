import type { ContentSweepSkipReason, SnapshotPruneOptions } from '@wisecom/atlas-types';
import { is_prune_interrupted } from '@/services/retention/prune-interruption';
import {
  settle_versions,
  versions_under,
  type PruneTally,
  type PrunableVersion,
} from '@/services/retention/prune-tally';
import { assert_lease_held } from '@/services/retention/pruned-manifest-removal';
import type { ReferencedKeySet } from '@/services/retention/referenced-key-set';
import {
  read_owner_references,
  type SweepReferences,
} from '@/services/retention/remaining-references';
import type {
  PrunableManifest,
  PruneWrites,
  SnapshotPruneTarget,
} from '@/services/retention/snapshot-prune-target';

/**
 * Deletes every version of every content object under the owner's content prefixes that no
 * remaining manifest or index references, or for a dry run counts them. Returns why the sweep did
 * not run to the end, or undefined when it did.
 *
 * Content keys are per owner: a blob's ciphertext is bound to its owner's prefix, so another
 * owner's manifest can never reference it, and deduplication never crosses owners. The scan
 * therefore reads this owner's manifests and indexes only. It is skipped while the owner has a
 * quarantined manifest or index, or one that cannot be read, because their references are unknown.
 */
export async function sweep_unreferenced_content<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  sources: SweepReferences<M>,
  writes: PruneWrites,
  tally: PruneTally,
  options: SnapshotPruneOptions,
): Promise<ContentSweepSkipReason | undefined> {
  const owner = await read_owner_references(target, sources);
  if (owner.status !== 'complete') return owner.status;

  const storage = target.ctx.storage;
  for (const prefix of target.content_prefixes) {
    if (is_prune_interrupted(options)) return 'interrupted';
    assert_lease_held(writes);
    const versions = unreferenced(versions_under(storage, prefix), owner.references, options);
    await settle_versions(storage, versions, tally, { dry_run: writes.dry_run });
  }
  return is_prune_interrupted(options) ? 'interrupted' : undefined;
}

/** The versions of unreferenced keys, until the run is cancelled. */
async function* unreferenced(
  versions: AsyncIterable<PrunableVersion>,
  references: ReferencedKeySet,
  options: SnapshotPruneOptions,
): AsyncGenerator<PrunableVersion> {
  for await (const version of versions) {
    if (is_prune_interrupted(options)) return;
    if (!references.has(version.key)) yield version;
  }
}
