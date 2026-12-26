import type {
  ChainReadOptions,
  ChainReadReport,
  MailFolder,
  Manifest,
  ManifestEntry,
  ManifestRepository,
  TenantContext,
} from '@wisecom/atlas-types';
import { NotFoundError, UnreadableObjectsError } from '@wisecom/atlas-types';
import {
  select_older_snapshots,
  visit_chain_manifests,
} from '@wisecom/atlas-core/services/shared/snapshot-manifests/chain-manifest-reads';
import { SnapshotChainCheck } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';
import { RecordedFolderList } from '@/services/shared/recorded-folder-list';
import { SnapshotChainMerge } from '@/services/shared/snapshot-chain-merge';

/** What a snapshot actually contains: its whole chain, folded. */
export interface FoldedSnapshotChain {
  /** The snapshot's own manifest. */
  readonly target: Manifest;
  /** The live messages, each with its newest entry; see `SnapshotChainMerge`. */
  readonly entries: ManifestEntry[];
  /** Every folder the chain records, as the newest manifest naming it does. */
  readonly recorded_folders: MailFolder[];
  readonly manifest_count: number;
  /** Snapshots the chain went on without, and whether it could be checked for them. */
  readonly chain_report: ChainReadReport;
}

/** The snapshot a chain was read for, and what its chain was missing. */
export interface VisitedSnapshotChain {
  readonly target: Manifest;
  readonly chain_report: ChainReadReport;
}

/**
 * Folds a snapshot's manifest and every older manifest of the same mailbox, one at a time. An
 * Outlook manifest holds only that run's delta, so this chain is what a snapshot actually
 * contains. Verify, restore, save and read all use it, so they cannot drift (issue #432).
 *
 * Memory holds the live messages and one manifest, never the whole chain (issue #1169).
 */
export async function fold_snapshot_chain(
  manifests: ManifestRepository,
  ctx: TenantContext,
  snapshot_id: string,
  options: ChainReadOptions = {},
): Promise<FoldedSnapshotChain> {
  const merge = new SnapshotChainMerge();
  const folders = new RecordedFolderList();
  let manifest_count = 0;
  const fold = (manifest: Manifest): void => {
    merge.add(manifest);
    folders.add(manifest);
    manifest_count++;
  };
  const visited = await visit_snapshot_chain(manifests, ctx, snapshot_id, fold, options);
  return {
    ...visited,
    entries: merge.entries(),
    recorded_folders: folders.list(),
    manifest_count,
  };
}

/**
 * Passes a snapshot's manifest and then every older manifest of the same mailbox to `visit`, newest
 * first. Only the target's own `manifests/{owner_id}/` prefix is
 * read, never the whole tenant (issue #510), and the mailbox's summary index picks the older
 * manifests, so newer ones are never decrypted (#625).
 *
 * Rejects when a manifest the chain may need is damaged. What was visited is then not a whole
 * chain and must be discarded.
 *
 * A damaged manifest without a row has its `created_at` inside the ciphertext, and an Outlook
 * snapshot id carries no time, so nothing says whether it is older than the target. If it is, the
 * target's chain needs it: its messages, and the removals that hide deleted ones, exist nowhere
 * else. Leaving it out would restore a different mailbox than the one backed up, so the chain is
 * refused with every damaged key named rather than resolved without them (issue #631). A listed
 * manifest that is gone by the time it is read is refused the same way (issue #714), and so is a
 * chain that builds on a snapshot whose manifest is no longer listed, unless `options` allows an
 * incomplete result (issue #1217).
 */
export async function visit_snapshot_chain(
  manifests: ManifestRepository,
  ctx: TenantContext,
  snapshot_id: string,
  visit: (manifest: Manifest) => void,
  options: ChainReadOptions = {},
): Promise<VisitedSnapshotChain> {
  const target = await manifests.find_by_snapshot(ctx, snapshot_id);
  if (!target) throw new NotFoundError(`No manifest found for snapshot ${snapshot_id}`);
  const listing = await manifests.list_snapshot_summaries(ctx, target.owner_id);
  if (listing.unreadable_keys.length > 0) {
    throw chain_refusal(target.snapshot_id, listing.unreadable_keys);
  }
  const check = new SnapshotChainCheck(listing);
  const check_and_visit = (manifest: Manifest): void => {
    check.add(manifest);
    visit(manifest);
  };
  check_and_visit(target);
  const { refused_keys, first_error } = await visit_chain_manifests(
    select_older_snapshots(listing.summaries, target),
    (key) => manifests.read_manifest_at(ctx, key),
    check_and_visit,
  );
  if (refused_keys.length > 0) throw chain_refusal(target.snapshot_id, refused_keys, first_error);
  const checked = { workload: 'Outlook', snapshot_id: target.snapshot_id };
  return { target, chain_report: check.settle(checked, options) };
}

/** The error a chain that may need damaged, or needs missing, manifests is refused with. */
function chain_refusal(snapshot_id: string, keys: string[], cause?: Error): UnreadableObjectsError {
  return new UnreadableObjectsError(
    `Snapshot ${snapshot_id} cannot be resolved: its chain may need a damaged or missing Outlook manifest`,
    keys,
    cause ? { cause } : undefined,
  );
}

/**
 * Finds a message in a snapshot's merged chain. A 1-based index counts the target manifest, the
 * list `outlook list -s` prints, so an index never means a different message between commands. An
 * `object_id` matches anywhere in the chain, which is how a message carried over from an earlier
 * run is addressed. `merged` comes from `fold_snapshot_chain`, so removed messages never match.
 */
export function resolve_message_ref(
  target: Manifest,
  merged: ManifestEntry[],
  ref: string,
): ManifestEntry | undefined {
  const index = message_index_of(ref);
  const object_id = index !== undefined ? target.entries[index - 1]?.object_id : ref;
  return merged.find((e) => e.object_id === object_id);
}

/** The 1-based message index a reference names, or undefined when it is a message ID. */
export function message_index_of(ref: string): number | undefined {
  const index = Number(ref);
  return Number.isInteger(index) && index >= 1 ? index : undefined;
}

/**
 * Finds the message a 1-based index names, from the target manifest alone. The target heads its
 * merged chain and its own entries win over its removals, so the merge would return this entry
 * too: an index never needs the older manifests (#625). A message recorded twice in one run is
 * found in its last entry, as the merge finds it.
 */
export function find_indexed_message(target: Manifest, index: number): ManifestEntry | undefined {
  const object_id = target.entries[index - 1]?.object_id;
  return object_id === undefined
    ? undefined
    : target.entries.findLast((e) => e.object_id === object_id);
}
