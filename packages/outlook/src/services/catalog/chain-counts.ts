import {
  HASHED_OBJECT_ID_LENGTH,
  UnreadableObjectsError,
  type Manifest,
  type OutlookSnapshotAggregates,
  type OutlookSnapshotIdSets,
  type OutlookSnapshotSummary,
  type TenantContext,
} from '@wisecom/atlas-types';
import {
  id_sets_of_manifest,
  read_outlook_id_sets,
  write_outlook_id_sets,
} from '@/services/catalog/snapshot-id-sets';
import { logger } from '@wisecom/atlas-core/utils/logger';

/** How many ID-set objects are fetched at once while a chain is counted. */
const ID_SET_READ_CONCURRENCY = 8;

/** Reads a manifest by key; the fallback when a row's ID-set object is missing. */
export type OutlookManifestReader = (
  ctx: TenantContext,
  key: string,
) => Promise<Manifest | undefined>;

/** Where one row's ID sets came from. Inline and manifest sets are not stored in an object yet. */
type IdSetSource = 'inline' | 'object' | 'manifest' | 'none';

interface RowIdSets {
  readonly sets: OutlookSnapshotIdSets;
  readonly source: IdSetSource;
}

const NO_IDS: OutlookSnapshotIdSets = { object_ids: '', removed_ids: '' };

/**
 * Gives every row its `chain_object_count` for a read. Rows that all carry one are returned as
 * they are, at no storage cost. Otherwise the counts are computed from the rows' inline ID sets,
 * reading ID-set objects only for rows without inline sets. Never writes.
 */
export async function complete_chain_counts_for_read(
  ctx: TenantContext,
  owner_id: string,
  rows: readonly OutlookSnapshotSummary[],
  read_manifest: OutlookManifestReader,
): Promise<OutlookSnapshotSummary[]> {
  if (rows.every((row) => row.chain_object_count !== undefined)) return [...rows];
  const counted = await count_chain(ctx, owner_id, rows, read_manifest);
  return rows.map((row) => ({ ...row, chain_object_count: counted.counts.get(row.snapshot_id) }));
}

/**
 * Prepares rows for a summary write: recomputes every row's `chain_object_count`, so a removed
 * snapshot no longer counts in the rows after it, stores each row's ID sets that are not yet in an
 * ID-set object, and drops the inline sets, so the summary's size does not grow with the mailbox.
 */
export async function complete_chain_counts_for_write(
  ctx: TenantContext,
  owner_id: string,
  rows: readonly OutlookSnapshotSummary[],
  read_manifest: OutlookManifestReader,
): Promise<OutlookSnapshotSummary[]> {
  const counted = await count_chain(ctx, owner_id, rows, read_manifest);
  for (const row of rows) {
    const read = counted.sets.get(row.snapshot_id);
    if (read?.source === 'inline' || read?.source === 'manifest') {
      await write_outlook_id_sets(ctx, owner_id, row.snapshot_id, read.sets);
    }
  }
  return rows.map((row) => ({
    ...row,
    chain_object_count: counted.counts.get(row.snapshot_id),
    ...(row.aggregates ? { aggregates: without_id_sets(row.aggregates) } : {}),
  }));
}

/**
 * Counts the messages a mailbox holds after a backup run. A quiet run reports the head's chain; a
 * run that wrote a manifest reports that manifest over the chain of the existing rows, newest first.
 */
export async function count_objects_after_run(
  ctx: TenantContext,
  owner_id: string,
  newest_first: readonly OutlookSnapshotSummary[],
  written: Manifest | undefined,
  read_manifest: OutlookManifestReader,
): Promise<number> {
  if (written === undefined && newest_first[0]?.chain_object_count !== undefined) {
    return newest_first[0].chain_object_count;
  }
  const counted = await count_chain(ctx, owner_id, newest_first, read_manifest);
  if (written === undefined) return counted.live.size;
  apply_id_sets(counted.live, id_sets_of_manifest(written));
  return counted.live.size;
}

/**
 * Moves the live set forward by one newer snapshot. Its removals go first, so a message it both
 * removed and recorded, a move between folders, stays live, as it does in `merge_snapshot_entries`.
 */
export function apply_id_sets(live: Set<string>, sets: OutlookSnapshotIdSets): void {
  for (const id of split_hashed_ids(sets.removed_ids)) live.delete(id);
  for (const id of split_hashed_ids(sets.object_ids)) live.add(id);
}

/** The inline ID sets of a row, when it carries them. */
export function inline_id_sets(row: OutlookSnapshotSummary): OutlookSnapshotIdSets | undefined {
  const aggregates = row.aggregates;
  if (aggregates?.object_ids === undefined || aggregates.removed_ids === undefined) {
    return undefined;
  }
  return { object_ids: aggregates.object_ids, removed_ids: aggregates.removed_ids };
}

/** Orders rows by creation time, oldest first: `load_snapshot_chain` walks them in reverse. */
export function oldest_first(rows: readonly OutlookSnapshotSummary[]): OutlookSnapshotSummary[] {
  return [...rows].sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
}

interface CountedChain {
  /** Messages alive after each snapshot, by snapshot ID. */
  readonly counts: Map<string, number>;
  readonly sets: Map<string, RowIdSets>;
  /** Messages alive at the newest row. */
  readonly live: Set<string>;
}

/** Walks the rows oldest first, counting the live messages after each. */
async function count_chain(
  ctx: TenantContext,
  owner_id: string,
  rows: readonly OutlookSnapshotSummary[],
  read_manifest: OutlookManifestReader,
): Promise<CountedChain> {
  const ordered = oldest_first(rows);
  const sets = await read_row_id_sets(ctx, owner_id, ordered, read_manifest);
  const live = new Set<string>();
  const counts = new Map<string, number>();
  for (const row of ordered) {
    apply_id_sets(live, sets.get(row.snapshot_id)?.sets ?? NO_IDS);
    counts.set(row.snapshot_id, live.size);
  }
  return { counts, sets, live };
}

/** Reads every row's ID sets, a bounded number at a time. */
async function read_row_id_sets(
  ctx: TenantContext,
  owner_id: string,
  rows: readonly OutlookSnapshotSummary[],
  read_manifest: OutlookManifestReader,
): Promise<Map<string, RowIdSets>> {
  const sets = new Map<string, RowIdSets>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      const row = rows[next++]!;
      sets.set(row.snapshot_id, await id_sets_of_row(ctx, owner_id, row, read_manifest));
    }
  };
  await Promise.all(Array.from({ length: ID_SET_READ_CONCURRENCY }, worker));
  return sets;
}

/**
 * One row's ID sets: inline on rows written before #921 and on rows just built from a manifest,
 * otherwise from its ID-set object, and from its manifest when that object is missing or damaged.
 */
async function id_sets_of_row(
  ctx: TenantContext,
  owner_id: string,
  row: OutlookSnapshotSummary,
  read_manifest: OutlookManifestReader,
): Promise<RowIdSets> {
  const inline = inline_id_sets(row);
  if (inline !== undefined) return { sets: inline, source: 'inline' };
  const stored = await read_outlook_id_sets(ctx, owner_id, row.snapshot_id);
  if (stored !== undefined) return { sets: stored, source: 'object' };
  const manifest = await read_manifest_or_undefined(ctx, row.manifest_key, read_manifest);
  if (manifest !== undefined) return { sets: id_sets_of_manifest(manifest), source: 'manifest' };
  logger.warn(
    `Outlook snapshot ${row.snapshot_id} has neither an ID set nor a readable manifest; ` +
      'its messages are left out of the chain counts',
  );
  return { sets: NO_IDS, source: 'none' };
}

async function read_manifest_or_undefined(
  ctx: TenantContext,
  key: string,
  read_manifest: OutlookManifestReader,
): Promise<Manifest | undefined> {
  try {
    return await read_manifest(ctx, key);
  } catch (err) {
    // A damaged manifest is reported by the listing that names it; the count goes on without it.
    if (err instanceof UnreadableObjectsError) return undefined;
    throw err;
  }
}

function without_id_sets(aggregates: OutlookSnapshotAggregates): OutlookSnapshotAggregates {
  const { object_ids: _object_ids, removed_ids: _removed_ids, ...rest } = aggregates;
  return rest;
}

/** Splits a row's concatenated hashed IDs into one string per ID. */
function split_hashed_ids(joined: string): string[] {
  const ids: string[] = [];
  for (let start = 0; start < joined.length; start += HASHED_OBJECT_ID_LENGTH) {
    ids.push(joined.slice(start, start + HASHED_OBJECT_ID_LENGTH));
  }
  return ids;
}
