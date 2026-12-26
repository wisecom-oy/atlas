import type {
  ChainReadOptions,
  ChainReadReport,
  ReadableSnapshotSummaries,
  SnapshotChainLink,
  SnapshotSummary,
  TenantContext,
} from '@wisecom/atlas-types';
import { NotFoundError, UnreadableObjectsError } from '@wisecom/atlas-types';
import {
  select_older_snapshots,
  visit_chain_manifests,
} from '@wisecom/atlas-core/services/shared/snapshot-manifests/chain-manifest-reads';
import { SnapshotChainCheck } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';

/**
 * Manifest lookups for one owning segment. The two providers name the listing after what they own
 * (`list_readable_snapshots_by_owner`, `list_readable_snapshots_by_site`), so the caller passes the
 * pair rather than the repository.
 */
export interface DriveManifestLookup<TManifest> {
  /** Workload name for operator-facing errors: the message has always named it. */
  readonly workload: string;
  readonly find_by_snapshot: (
    ctx: TenantContext,
    owner_id: string,
    snapshot_id: string,
  ) => Promise<TManifest | undefined>;
  /** The owner's snapshots from its summary index, which picks the manifests a chain reads. */
  readonly list_snapshot_summaries: (
    ctx: TenantContext,
    owner_id: string,
  ) => Promise<ReadableSnapshotSummaries<SnapshotSummary>>;
  /** Reads one manifest; undefined when absent, `UnreadableContentError` when damaged. */
  readonly read_manifest_at: (ctx: TenantContext, key: string) => Promise<TManifest | undefined>;
}

/** What chain selection needs from a drive manifest. */
export interface DriveChainLink extends SnapshotChainLink {
  readonly snapshot_id: string;
  readonly created_at: Date;
}

/** The snapshot whose chain was read and the damaged manifests it did not need. */
export interface DriveManifestChain<TManifest> {
  /** The manifest of the snapshot the chain was read for. */
  readonly target: TManifest;
  /** Damaged manifests newer than the target, which its chain never reads (issue #631). */
  readonly unreadable_keys: string[];
  /** Snapshots the chain went on without, and whether it could be checked for them. */
  readonly chain_report: ChainReadReport;
}

/**
 * Reads a drive snapshot's manifest and then every older manifest of the same owner, newest first,
 * passing each to `visit` without keeping it (issue #1169). When this rejects, what was visited is
 * not a whole chain and must be discarded.
 *
 * A drive manifest holds one delta, so a snapshot is this whole chain folded (issue #173). The
 * owner's summary index says which manifests are older, so newer ones are never decrypted (#625).
 *
 * A manifest the summary has no row for, and that fails to decrypt, is placed in time by the epoch
 * in its snapshot id. One newer than the target is outside the chain and is only reported. One at
 * or before the target, or one whose key carries no epoch, may hold the newest state of some file
 * or the tombstone hiding a deleted one, so the chain is refused with its key named rather than
 * answered with older data (issue #631). A listed older manifest that is gone by the time it is
 * read is refused the same way (issue #714), and so is a chain that builds on a snapshot whose
 * manifest is no longer listed, unless `options` allows an incomplete result (issue #1217).
 */
export async function visit_drive_manifest_chain<TManifest extends DriveChainLink>(
  manifests: DriveManifestLookup<TManifest>,
  ctx: TenantContext,
  owner_id: string,
  snapshot_id: string,
  visit: (manifest: TManifest) => void,
  options: ChainReadOptions = {},
): Promise<DriveManifestChain<TManifest>> {
  const target = await manifests.find_by_snapshot(ctx, owner_id, snapshot_id);
  if (!target) {
    throw new NotFoundError(`No ${manifests.workload} manifest found for snapshot ${snapshot_id}`);
  }

  const listing = await manifests.list_snapshot_summaries(ctx, owner_id);
  const target_time = target.created_at.getTime();
  const needed = listing.unreadable_keys.filter((key) => !is_newer_than(key, target_time));
  if (needed.length > 0) throw chain_refusal(manifests.workload, snapshot_id, needed);

  const check = new SnapshotChainCheck(listing);
  const check_and_visit = (manifest: TManifest): void => {
    check.add(manifest);
    visit(manifest);
  };
  check_and_visit(target);
  const { refused_keys } = await visit_chain_manifests(
    select_older_snapshots(listing.summaries, target),
    (key) => manifests.read_manifest_at(ctx, key),
    check_and_visit,
  );
  if (refused_keys.length > 0) throw chain_refusal(manifests.workload, snapshot_id, refused_keys);
  const chain_report = check.settle({ workload: manifests.workload, snapshot_id }, options);
  return { target, unreadable_keys: listing.unreadable_keys, chain_report };
}

/** The error a chain that needs damaged manifests is refused with. */
function chain_refusal(workload: string, snapshot_id: string, keys: string[]): Error {
  return new UnreadableObjectsError(
    `Snapshot ${snapshot_id} cannot be resolved: its chain needs damaged or missing ${workload} manifest(s)`,
    keys,
  );
}

/** Epoch milliseconds in a `<workload>-snap-{epoch}-{suffix}.json` key; undefined without one. */
export function snapshot_epoch_of_key(key: string): number | undefined {
  const match = /-snap-(\d+)-[^/]*\.json$/.exec(key);
  return match ? Number(match[1]) : undefined;
}

/** Whether a manifest key's snapshot was taken strictly after `time`; unknown counts as not. */
function is_newer_than(key: string, time: number): boolean {
  const epoch = snapshot_epoch_of_key(key);
  return epoch !== undefined && epoch > time;
}
