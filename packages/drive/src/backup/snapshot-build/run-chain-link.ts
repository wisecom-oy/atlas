import type {
  LatestReadableManifest,
  ReadableManifestListing,
  SnapshotChainLink,
} from '@wisecom/atlas-types';
import {
  link_onto,
  run_covers_chain,
  start_of_chain,
  unhealed_chain_warning,
} from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-link';
import { snapshot_id_of_key } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';
import type { DriveManifestEntry } from '@/drive-ports';
import type { SnapshotBoundCursor } from '@/shared/delta-cursor/cursor-snapshot-binding';
import type { DriveChainManifest } from '@/shared/snapshot-chain/manifest-chain';
import { snapshot_epoch_of_key } from '@/shared/snapshot-chain/manifest-chain-loader';
import { fold_drive_snapshot_chain } from '@/shared/snapshot-chain/snapshot-chain-fold';

/** What a finished scan knows about the snapshots before it and about how much it read. */
export interface DriveChainRun<E extends DriveManifestEntry, M extends DriveChainManifest> {
  /** The newest readable manifest the run started from. */
  readonly head: LatestReadableManifest<M>;
  /** The cursor the run resumed; undefined when it read every drive in full. */
  readonly resumed_cursor: SnapshotBoundCursor | undefined;
  /** What the run was asked to capture; see `SnapshotChainLink.captured_scopes`. */
  readonly scopes: readonly string[];
  /** Every drive of the owner, and those whose full listing finished. */
  readonly drives: readonly { readonly drive_id: string }[];
  readonly recrawls: readonly { readonly drive_id: string }[];
  readonly interrupted: boolean;
  readonly entries: readonly E[];
  readonly list_snapshots: () => Promise<ReadableManifestListing<M & { readonly entries: E[] }>>;
}

/** How the run's manifest joins the chain. */
export interface DriveRunLink<E> {
  readonly link: SnapshotChainLink;
  /** Entries of older snapshots the manifest has to repeat to stand alone. */
  readonly carried_entries: E[];
  /** Why a chain with a missing snapshot goes on, when it does. */
  readonly warning?: string | undefined;
}

/**
 * Decides which snapshot a run's manifest builds on (issue #1217).
 *
 * A run that listed every drive in full starts a new chain. It wrote an entry for everything it
 * could store and a tombstone for everything gone. What is left are files it could not store and
 * drives it could not list, so their entries are carried over from the older snapshots. The
 * manifest then holds all a restore needs, which is also how the backup after a gap closes it.
 *
 * Every other run needs an older snapshot: the one its cursor was saved with, or the newest. A
 * damaged manifest newer than the readable head is linked to instead, so that moving it aside
 * later shows as the gap it is.
 */
export async function link_run_to_chain<E extends DriveManifestEntry, M extends DriveChainManifest>(
  run: DriveChainRun<E, M>,
): Promise<DriveRunLink<E>> {
  const { head, scopes } = run;
  const parent = parent_snapshot(head, run.resumed_cursor);
  if (parent === undefined) return { link: start_of_chain(scopes), carried_entries: [] };

  const obstacle = why_not_self_contained(run);
  if (obstacle === undefined) {
    const { manifests } = await run.list_snapshots();
    return { link: start_of_chain(scopes), carried_entries: entries_to_carry(run, manifests) };
  }
  const parent_scopes =
    head.manifest?.snapshot_id === parent ? head.manifest.captured_scopes : undefined;
  const link = link_onto(parent, parent_scopes, scopes);
  const missing = head.missing_snapshot_ids ?? [];
  if (missing.length === 0) return { link, carried_entries: [] };
  return { link, carried_entries: [], warning: unhealed_chain_warning(missing, obstacle) };
}

/** The snapshot a run that is not self-contained needs; undefined when none came before it. */
function parent_snapshot(
  head: LatestReadableManifest<DriveChainManifest>,
  resumed_cursor: SnapshotBoundCursor | undefined,
): string | undefined {
  if (resumed_cursor?.snapshot_id) return resumed_cursor.snapshot_id;
  const damaged_head = head.unreadable_keys.find(
    (key) =>
      (snapshot_epoch_of_key(key) ?? -Infinity) >
      (head.manifest?.created_at.getTime() ?? -Infinity),
  );
  return damaged_head ? snapshot_id_of_key(damaged_head) : head.manifest?.snapshot_id;
}

/** Why the run's manifest cannot stand alone, or undefined when it can. */
function why_not_self_contained<E extends DriveManifestEntry, M extends DriveChainManifest>(
  run: DriveChainRun<E, M>,
): string | undefined {
  const listed = new Set(run.recrawls.map(({ drive_id }) => drive_id));
  const listed_all = run.drives.every(({ drive_id }) => listed.has(drive_id));
  if (
    run.resumed_cursor !== undefined ||
    run.interrupted ||
    run.drives.length === 0 ||
    !listed_all
  ) {
    return 'this run did not list everything in full';
  }
  if (!run_covers_chain(run.scopes, run.head.manifest?.captured_scopes)) {
    return 'this run was limited to a folder and earlier ones captured more. Run it once without the limit';
  }
  return undefined;
}

/** The live items of the older snapshots that the run has neither an entry nor a tombstone for. */
function entries_to_carry<E extends DriveManifestEntry, M extends DriveChainManifest>(
  run: DriveChainRun<E, M>,
  manifests: readonly (M & { readonly entries: E[] })[],
): E[] {
  const newest_first = [...manifests].sort(
    (a, b) => b.created_at.getTime() - a.created_at.getTime(),
  );
  const start = newest_first.findIndex((manifest) => manifest.builds_on === null);
  const needed = start === -1 ? newest_first : newest_first.slice(0, start + 1);
  const written = new Set(run.entries.map((entry) => entry.file_id));
  return fold_drive_snapshot_chain(needed)
    .map(({ entry }) => entry)
    .filter((entry) => entry.change_type !== 'deleted' && !written.has(entry.file_id));
}
