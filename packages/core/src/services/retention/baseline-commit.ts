import type {
  HeldOwnerLease,
  ReadableSnapshotSummaries,
  SnapshotSummary,
} from '@wisecom/atlas-types';
import { UnreadableContentError, UnreadableObjectsError } from '@wisecom/atlas-types';
import {
  baseline_chain_keys,
  type SnapshotPrunePlan,
} from '@/services/retention/snapshot-prune-plan';
import type {
  PrunableManifest,
  SnapshotPruneTarget,
} from '@/services/retention/snapshot-prune-target';
import { SnapshotChainCheck } from '@/services/shared/snapshot-manifests/snapshot-chain-check';

/** A baseline folded in memory, and whether storage already holds exactly it. */
export interface FoldedBaseline<M> {
  readonly baseline: M;
  readonly already_stored: boolean;
}

/**
 * Folds the chain of every baseline the plan names. Each chain is read one manifest at a time,
 * the baseline first and then older ones, so memory holds the growing baseline and one manifest.
 *
 * Every link must read: a missing or damaged one may hold the newest state of an item, or the
 * removal that hides it, and folding without it would change what the kept snapshot restores. The
 * prune is refused with each such key named, before anything is written.
 *
 * A snapshot that was already gone does not stop the prune: the baseline goes on naming it, so its
 * restore is refused as before (issue #1217).
 */
export async function fold_baselines<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  plan: SnapshotPrunePlan<SnapshotSummary>,
  listing: ReadableSnapshotSummaries<SnapshotSummary>,
): Promise<FoldedBaseline<M>[]> {
  const folded: FoldedBaseline<M>[] = [];
  for (const baseline of plan.baselines) {
    const check = new SnapshotChainCheck(listing);
    const { stored, baseline: contents } = await fold_baseline(
      target,
      baseline_chain_keys(plan, baseline),
      check,
    );
    const linked = with_baseline_link(contents, check, plan);
    const already_stored = target.baseline_matches(stored, linked) && same_link(stored, linked);
    folded.push({ baseline: linked, already_stored });
  }
  return folded;
}

/**
 * Writes each baseline storage does not already hold. A repeated run folds the same chain into the
 * same baseline, finds it stored, and writes nothing.
 */
export async function commit_baselines<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  folded: readonly FoldedBaseline<M>[],
  lease: HeldOwnerLease,
): Promise<void> {
  for (const { baseline, already_stored } of folded) {
    if (already_stored) continue;
    lease.assert_held();
    await target.commit_baseline(baseline, lease);
  }
}

async function fold_baseline<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  chain_keys: readonly string[],
  check: SnapshotChainCheck,
): Promise<{ readonly stored: M; readonly baseline: M }> {
  const fold = target.start_fold();
  let stored: M | undefined;
  for (const key of chain_keys) {
    const manifest = await read_chain_link(target, key);
    stored ??= manifest;
    fold.add(manifest);
    check.add(manifest);
  }
  if (stored === undefined) throw new Error('A baseline chain always holds the baseline');
  return { stored, baseline: fold.result() };
}

/** The baseline with the links that hold once the pruned snapshots are gone. */
function with_baseline_link<M extends PrunableManifest>(
  baseline: M,
  check: SnapshotChainCheck,
  { kept, baselines, pruned }: SnapshotPrunePlan<SnapshotSummary>,
): M {
  const { builds_on: _parent, replaced_snapshot_ids: _replaced, ...unlinked } = baseline;
  const linked_ids = kept
    .filter((row) => !baselines.includes(row))
    .flatMap(({ builds_on }) => builds_on ?? []);
  const link = check.baseline_link(new Set(pruned.map((row) => row.snapshot_id)), linked_ids);
  // The rest of a manifest without its optional link fields is still that manifest.
  return { ...unlinked, ...link } as M;
}

function same_link(stored: PrunableManifest, folded: PrunableManifest): boolean {
  return (
    stored.builds_on === folded.builds_on &&
    JSON.stringify(stored.replaced_snapshot_ids) === JSON.stringify(folded.replaced_snapshot_ids)
  );
}

async function read_chain_link<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  key: string,
): Promise<M> {
  let manifest: M | undefined;
  try {
    manifest = await target.read_manifest(key);
  } catch (err) {
    if (err instanceof UnreadableContentError) throw chain_refusal(target.label, key, err);
    throw err;
  }
  if (manifest === undefined) throw chain_refusal(target.label, key);
  return manifest;
}

function chain_refusal(label: string, key: string, cause?: Error): UnreadableObjectsError {
  return new UnreadableObjectsError(
    `Snapshots were not pruned: the oldest kept snapshot's chain needs a damaged or missing ` +
      `${label} manifest`,
    [key],
    cause ? { cause } : undefined,
  );
}
