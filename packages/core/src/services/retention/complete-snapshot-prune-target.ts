import type {
  HeldOwnerLease,
  ReadableSnapshotSummaries,
  TenantContext,
} from '@wisecom/atlas-types';
import { quarantined_copies_of } from '@/services/quarantine/stored-object-quarantine';
import type { ReferencedKeySet } from '@/services/retention/referenced-key-set';
import type {
  PrunableManifest,
  ReferenceScanOutcome,
  RetainableSnapshotSummary,
  SnapshotPruneTarget,
} from '@/services/retention/snapshot-prune-target';

/** A stored snapshot record, with the creation time the prune orders snapshots by. */
export interface PrunableSnapshot<T> extends PrunableManifest {
  /** The record as storage holds it: a manifest, or a Teams snapshot index. */
  readonly stored: T;
}

/**
 * One owner of a workload whose every snapshot record lists everything the snapshot holds. Contacts
 * and Calendar manifests and Teams snapshot indexes are written that way: an unchanged item points
 * at the same content object as the snapshot before, so nothing has to be folded into a kept
 * snapshot when an older one goes.
 */
export interface CompleteSnapshotOwner<T> {
  /** Workload name for operator-facing messages, e.g. `Contacts`. */
  readonly label: string;
  readonly ctx: TenantContext;
  /** The prefix holding exactly this owner's snapshot records. */
  readonly manifest_prefix: string;
  /** Prefixes holding content only this owner's snapshot records reference. */
  readonly content_prefixes: readonly string[];
  readonly list_summaries: () => Promise<ReadableSnapshotSummaries<RetainableSnapshotSummary>>;
  /** Reads one record; undefined when absent, `UnreadableContentError` when damaged. */
  readonly read_manifest: (key: string) => Promise<PrunableSnapshot<T> | undefined>;
  /** Drops the removed snapshots' summary rows; logs instead of failing. */
  readonly forget_rows: (snapshot_ids: readonly string[], lease: HeldOwnerLease) => Promise<void>;
  /** Every content key one record references directly. */
  readonly references_of: (stored: T) => Iterable<string | undefined>;
  /**
   * Adds the keys referenced through the records or beside them, such as Teams shards and read
   * checkpoints, after every remaining record was seen.
   */
  readonly add_external_references?: (
    references: ReferencedKeySet,
  ) => Promise<ReferenceScanOutcome>;
}

/**
 * Builds the prune's view of an owner whose snapshots are complete. Nothing is folded, so the
 * prune only removes the old records and then the content no remaining record references. The
 * delta cursor names the newest snapshot, which a prune never removes, so it is left alone and the
 * next backup stays incremental.
 */
export function complete_snapshot_prune_target<T>(
  owner: CompleteSnapshotOwner<T>,
): SnapshotPruneTarget<PrunableSnapshot<T>> {
  return {
    label: owner.label,
    ctx: owner.ctx,
    manifest_prefix: owner.manifest_prefix,
    content_prefixes: owner.content_prefixes,
    quarantine_prefixes: quarantined_copies_of([owner.manifest_prefix]),
    stale_satellites: [],
    complete_snapshots: true,
    list_summaries: owner.list_summaries,
    read_manifest: owner.read_manifest,
    start_fold: never_folded,
    baseline_matches: never_folded,
    commit_baseline: never_folded,
    satellite_scopes: () => [],
    forget_rows: owner.forget_rows,
    add_references: (snapshot, references): void => {
      for (const key of owner.references_of(snapshot.stored)) references.add(key);
    },
    add_external_references: (references) =>
      owner.add_external_references?.(references) ?? Promise.resolve('complete'),
  };
}

/** `complete_snapshots` keeps the prune from folding; reaching here is a bug, not a state. */
function never_folded(): never {
  throw new Error('A complete snapshot is never folded into a baseline');
}
