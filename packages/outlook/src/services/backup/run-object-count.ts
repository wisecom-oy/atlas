import type { Manifest, OutlookSnapshotSummary, TenantContext } from '@wisecom/atlas-types';
import {
  count_objects_after_run,
  type OutlookManifestReader,
} from '@wisecom/atlas-core/services/catalog/outlook-chain-counts';
import { run_writes_snapshot } from '@/services/backup/mailbox-run-persister';

/** The mailbox state a run's message count is computed from. */
export interface RunChain {
  readonly ctx: TenantContext;
  readonly owner_id: string;
  /** The mailbox's summary rows read before the run, newest first. */
  readonly rows: readonly OutlookSnapshotSummary[];
  readonly read_manifest: OutlookManifestReader;
}

/**
 * Counts the messages of the snapshot a run reports, the merged chain `verify`, `restore -s` and
 * `save -s` read (issue #711): the run's own manifest over every earlier snapshot when the run
 * writes one, and the head's chain when it is quiet. A quiet run reads nothing; a run that writes
 * reads the chain's ID-set objects, which the summary write then finds in the context's cache.
 *
 * The manifest's `total_objects` stays the high-water mark the stale-delta safeguard reads.
 */
export async function count_run_objects(
  chain: RunChain,
  manifest: Manifest,
  previous: Manifest | undefined,
): Promise<number> {
  const written = run_writes_snapshot(manifest, previous) ? manifest : undefined;
  return count_objects_after_run(
    chain.ctx,
    chain.owner_id,
    chain.rows,
    written,
    chain.read_manifest,
  );
}

/** Joins the damaged manifest keys two reads reported, each key once. */
export function distinct_unreadable_keys(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())];
}
