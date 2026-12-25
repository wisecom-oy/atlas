import {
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
import { LegacyIdSetBuilder } from '@/services/catalog/legacy-id-placement';
import { LiveMessageIndex } from '@/services/catalog/live-message-index';
import { unknown_placement } from '@/services/catalog/snapshot-id-placement';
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

/** ID sets by manifest key. */
type PlacedSets = ReadonlyMap<string, OutlookSnapshotIdSets>;

/**
 * ID sets worked out through one tenant context for rows that had none with folders, by owner and
 * manifest key. A backup counts its chain before it writes the summary, which stores them, so the chain is
 * read once.
 */
const placed_sets_by_context = new WeakMap<TenantContext, Map<string, PlacedSets>>();

/** The chain whose ID sets are read, and how. */
interface IdSetRead {
  readonly ctx: TenantContext;
  readonly owner_id: string;
  readonly read_manifest: OutlookManifestReader;
  /**
   * Works out the folders of ID sets written before they named any (issue #1156), which reads the
   * chain's manifests. A backup does so once, because its summary write stores the result. A
   * listing does not, since it stores nothing and would read them on every call. Nor does a chain
   * without removals, where no folder decides a count.
   */
  readonly requires_folders: boolean;
}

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
  const read: IdSetRead = { ctx, owner_id, read_manifest, requires_folders: false };
  const counted = await count_chain(read, rows);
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
  const requires_folders = rows.some(records_removals);
  const read: IdSetRead = { ctx, owner_id, read_manifest, requires_folders };
  const counted = await count_chain(read, rows);
  for (const row of rows) {
    const { sets, source } = counted.sets.get(row.snapshot_id)!;
    if (source === 'inline' || source === 'manifest') {
      await write_outlook_id_sets(ctx, owner_id, row.snapshot_id, sets);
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
  const requires_folders =
    newest_first.some(records_removals) || !!written?.removed_object_ids?.length;
  const read: IdSetRead = { ctx, owner_id, read_manifest, requires_folders };
  const counted = await count_chain(read, newest_first);
  if (written === undefined) return counted.live.size;
  counted.live.apply(id_sets_of_manifest(written));
  return counted.live.size;
}

/** The inline ID sets of a row, when it carries them. */
export function inline_id_sets(row: OutlookSnapshotSummary): OutlookSnapshotIdSets | undefined {
  const aggregates = row.aggregates;
  if (aggregates?.object_ids === undefined || aggregates.removed_ids === undefined) {
    return undefined;
  }
  const { object_ids, removed_ids, placement } = aggregates;
  return { object_ids, removed_ids, ...(placement && { placement }) };
}

function records_removals(row: OutlookSnapshotSummary): boolean {
  return row.removed_count > 0;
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
  readonly live: LiveMessageIndex;
}

/** Walks the rows oldest first, counting the live messages after each. */
async function count_chain(
  read: IdSetRead,
  rows: readonly OutlookSnapshotSummary[],
): Promise<CountedChain> {
  const ordered = oldest_first(rows);
  const sets = await read_row_id_sets(read, ordered);
  if (read.requires_folders) await place_legacy_id_sets(read, ordered, sets);
  const live = new LiveMessageIndex();
  const counts = new Map<string, number>();
  for (const row of ordered) {
    live.apply(sets.get(row.snapshot_id)?.sets ?? NO_IDS);
    counts.set(row.snapshot_id, live.size);
  }
  return { counts, sets, live };
}

/** Reads every row's ID sets, a bounded number at a time. */
async function read_row_id_sets(
  read: IdSetRead,
  rows: readonly OutlookSnapshotSummary[],
): Promise<Map<string, RowIdSets>> {
  const sets = new Map<string, RowIdSets>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      const row = rows[next++]!;
      sets.set(row.snapshot_id, await id_sets_of_row(read, row));
    }
  };
  await Promise.all(Array.from({ length: ID_SET_READ_CONCURRENCY }, worker));
  return sets;
}

/**
 * One row's ID sets: inline on rows written before #921 and on rows just built from a manifest,
 * otherwise from its ID-set object, and from its manifest when that object is missing or damaged.
 */
async function id_sets_of_row(read: IdSetRead, row: OutlookSnapshotSummary): Promise<RowIdSets> {
  const inline = inline_id_sets(row);
  if (inline !== undefined) return { sets: inline, source: 'inline' };
  const stored = await read_outlook_id_sets(read.ctx, read.owner_id, row.snapshot_id);
  if (stored !== undefined) return { sets: stored, source: 'object' };
  const manifest = await read_manifest_or_undefined(read, row.manifest_key);
  if (manifest !== undefined) return { sets: id_sets_of_manifest(manifest), source: 'manifest' };
  logger.warn(
    `Outlook snapshot ${row.snapshot_id} has neither an ID set nor a readable manifest; ` +
      'its messages are left out of the chain counts',
  );
  return { sets: NO_IDS, source: 'none' };
}

/**
 * Replaces each row's ID sets that name no folder with sets that do, worked out from the row's
 * manifest and every older one. They are marked as not stored, so the summary write stores them
 * and the chain is not read for them again. A row whose manifest is damaged gets sets of unknown
 * folders, which count as before.
 */
async function place_legacy_id_sets(
  read: IdSetRead,
  ordered: readonly OutlookSnapshotSummary[],
  sets: Map<string, RowIdSets>,
): Promise<void> {
  const newest_legacy = ordered.findLastIndex(
    ({ snapshot_id }) => sets.get(snapshot_id)?.sets.placement === undefined,
  );
  if (newest_legacy === -1) return;
  const from_newest_legacy = ordered.slice(0, newest_legacy + 1).reverse();
  const placed = await placed_sets_of_chain(read, from_newest_legacy);
  for (const { snapshot_id, manifest_key } of from_newest_legacy) {
    const { sets: recorded, source } = sets.get(snapshot_id)!;
    if (recorded.placement !== undefined || source === 'none') continue;
    sets.set(snapshot_id, {
      sets: placed.get(manifest_key) ?? { ...recorded, placement: unknown_placement(recorded) },
      source: 'manifest',
    });
  }
}

/** The ID sets of the chain's manifests that name no folder, read newest first, one at a time. */
async function placed_sets_of_chain(
  read: IdSetRead,
  newest_first: readonly OutlookSnapshotSummary[],
): Promise<PlacedSets> {
  const by_owner = placed_sets_by_context.get(read.ctx) ?? new Map<string, PlacedSets>();
  placed_sets_by_context.set(read.ctx, by_owner);
  const known = by_owner.get(read.owner_id);
  if (known !== undefined) return known;
  const builder = new LegacyIdSetBuilder();
  for (const { manifest_key } of newest_first) {
    const manifest = await read_manifest_or_undefined(read, manifest_key);
    if (manifest !== undefined) builder.add(manifest_key, manifest);
  }
  const placed = builder.result();
  by_owner.set(read.owner_id, placed);
  return placed;
}

/** Reads one manifest of the chain; undefined when it is damaged. */
export async function read_manifest_or_undefined(
  read: Pick<IdSetRead, 'ctx' | 'read_manifest'>,
  key: string,
): Promise<Manifest | undefined> {
  try {
    return await read.read_manifest(read.ctx, key);
  } catch (err) {
    // A damaged manifest is reported by the listing that names it; the count goes on without it.
    if (err instanceof UnreadableObjectsError) return undefined;
    throw err;
  }
}

function without_id_sets(aggregates: OutlookSnapshotAggregates): OutlookSnapshotAggregates {
  const {
    object_ids: _object_ids,
    removed_ids: _removed_ids,
    placement: _placement,
    ...rest
  } = aggregates;
  return rest;
}
