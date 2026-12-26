import type { SnapshotSummary } from '@wisecom/atlas-types';
import { UnreadableContentError, UnreadableObjectsError } from '@wisecom/atlas-types';
import { ReferencedKeySet } from '@/services/retention/referenced-key-set';
import type {
  PrunableManifest,
  SnapshotPruneTarget,
  UnreadableReferences,
} from '@/services/retention/snapshot-prune-target';

/** The manifests the sweep keeps content for, and the satellite keys it no longer counts. */
export interface SweepReferences<M> {
  readonly remaining: AsyncIterable<M>;
  readonly excluded_keys: ReadonlySet<string>;
}

/** Every key an owner still references, or why that cannot be known. */
export type OwnerReferences =
  | { readonly status: 'complete'; readonly references: ReferencedKeySet }
  | { readonly status: 'quarantined_objects' }
  | ({ readonly status: 'unreadable_objects' } & UnreadableReferences);

/**
 * Reads what an owner still references: the one source both the content sweep and
 * `find_referenced_content` decide from, so a key one of them keeps is a key the other reports.
 *
 * The references are unknown while the owner has a quarantined manifest or index, or one that
 * cannot be read: it may reference content nothing else does.
 */
export async function read_owner_references<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  sources: SweepReferences<M>,
): Promise<OwnerReferences> {
  if (await has_quarantined_objects(target)) return { status: 'quarantined_objects' };
  return collect_remaining_references(target, sources);
}

async function has_quarantined_objects<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
): Promise<boolean> {
  for (const prefix of target.quarantine_prefixes) {
    if ((await target.ctx.storage.list(prefix, 1)).length > 0) return true;
  }
  return false;
}

/**
 * Collects every key the owner's remaining manifests and indexes reference, one manifest in
 * memory at a time.
 */
async function collect_remaining_references<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  { remaining, excluded_keys }: SweepReferences<M>,
): Promise<OwnerReferences> {
  const references = new ReferencedKeySet();
  try {
    for await (const manifest of remaining) target.add_references(manifest, references);
  } catch (err) {
    if (err instanceof UnreadableContentError) {
      return { status: 'unreadable_objects', unreadable_keys: unreadable_keys_of(err) };
    }
    throw err;
  }
  const external = await target.add_external_references?.(references, excluded_keys);
  return external === undefined || external === 'complete'
    ? { status: 'complete', references }
    : { status: 'unreadable_objects', unreadable_keys: external.unreadable_keys };
}

/** The keys a failed read names; empty when its error names none. */
export function unreadable_keys_of(err: unknown): readonly string[] {
  return err instanceof UnreadableObjectsError ? err.unreadable_keys : [];
}

/**
 * Reads every manifest the owner has now, from a fresh summary listing. Raises
 * `UnreadableContentError` when one is damaged, including one without a summary row.
 */
export async function* stored_manifests<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
): AsyncGenerator<M> {
  const listing = await target.list_summaries();
  if (listing.unreadable_keys.length > 0) {
    throw new UnreadableObjectsError(
      `${target.label} manifests could not be read`,
      listing.unreadable_keys,
    );
  }
  yield* read_rows(target, listing.summaries);
}

/**
 * The manifests a dry run leaves in place: every kept snapshot read from storage, except the
 * baselines, which are taken as folded in memory.
 */
export async function* planned_manifests<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  kept: readonly SnapshotSummary[],
  baselines: readonly M[],
): AsyncGenerator<M> {
  const baseline_ids = new Set(baselines.map((baseline) => baseline.snapshot_id));
  yield* baselines;
  yield* read_rows(
    target,
    kept.filter((row) => !baseline_ids.has(row.snapshot_id)),
  );
}

/** Reads each row's manifest in turn; one gone since the listing references nothing. */
async function* read_rows<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  rows: readonly SnapshotSummary[],
): AsyncGenerator<M> {
  for (const row of rows) {
    const manifest = await target.read_manifest(row.manifest_key);
    if (manifest !== undefined) yield manifest;
  }
}
