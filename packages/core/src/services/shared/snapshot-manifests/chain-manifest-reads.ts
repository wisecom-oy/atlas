import type { SnapshotSummary } from '@wisecom/atlas-types';
import { NotFoundError, UnreadableContentError } from '@wisecom/atlas-types';

const MAX_READS_AHEAD = 8;

/** Entries the manifests read ahead may hold together, so a large one is read on its own. */
const MAX_ENTRIES_AHEAD = 20_000;

/** The summary row of a manifest to read: its key, and its size, which paces the reads. */
export type ChainManifestRow = Pick<SnapshotSummary, 'manifest_key' | 'entry_count'>;

/** The listed manifests of a chain that could not be used. */
export interface ChainManifestRefusals {
  /** Listed keys whose manifest failed to decrypt or parse, or was gone by the time it was read. */
  readonly refused_keys: string[];
  /** Why the first damaged manifest could not be read; absent when every refused key was gone. */
  readonly first_error: UnreadableContentError | undefined;
}

type ReadOutcome<TManifest> =
  | { readonly manifest: TManifest | undefined }
  | { readonly damage: UnreadableContentError }
  | { readonly failure: unknown };

interface PendingRead<TManifest, TRow> {
  readonly row: TRow;
  readonly outcome: Promise<ReadOutcome<TManifest>>;
}

/**
 * Selects the snapshots a target's chain continues with: every other one taken at or before it,
 * newest first. Snapshots taken at the same instant keep the order of `rows`.
 */
export function select_older_snapshots<
  TRow extends Pick<SnapshotSummary, 'snapshot_id' | 'created_at'>,
>(rows: readonly TRow[], target: Pick<SnapshotSummary, 'snapshot_id' | 'created_at'>): TRow[] {
  const cutoff = target.created_at.getTime();
  return rows
    .filter((row) => row.snapshot_id !== target.snapshot_id && row.created_at.getTime() <= cutoff)
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
}

/**
 * The rows of the snapshots a target needs, newest first: itself and every older one down to the
 * one that starts its chain.
 *
 * @throws NotFoundError when the target has no row.
 */
export function select_needed_snapshots<
  TRow extends Pick<SnapshotSummary, 'snapshot_id' | 'created_at' | 'builds_on'>,
>(rows: readonly TRow[], snapshot_id: string): TRow[] {
  const target = rows.find((row) => row.snapshot_id === snapshot_id);
  if (target === undefined) throw new NotFoundError(`Snapshot ${snapshot_id} is not listed`);
  const chain = [target, ...select_older_snapshots(rows, target)];
  const start = chain.findIndex((row) => row.builds_on === null);
  return start === -1 ? chain : chain.slice(0, start + 1);
}

/**
 * Reads the manifests the summary index lists for a chain and passes them to `visit` in the order
 * of `rows`, keeping none (issue #1169). Small ones are read a few ahead; a large one is not read
 * until the visitor is done with those before it.
 *
 * Every listed key is a link the chain needs. The summary reader returns rows only for keys its
 * listing found, so a key that reads as absent was removed after that listing, by quarantine, an
 * owner delete or lifecycle expiry. Folding the chain without it would answer with fewer items
 * and without the removals it recorded, so an absent link is refused like a damaged one rather
 * than dropped (issue #714). The caller must discard what it visited when any key is refused. The
 * manifests after a refused one are still read, so that every such key is named, but not visited.
 */
export async function visit_chain_manifests<TManifest, TRow extends ChainManifestRow>(
  rows: readonly TRow[],
  read: (key: string) => Promise<TManifest | undefined>,
  visit: (manifest: TManifest, row: TRow) => void,
): Promise<ChainManifestRefusals> {
  const damaged_keys: string[] = [];
  const absent_keys: string[] = [];
  let first_error: UnreadableContentError | undefined;

  // In a function of its own, so that no manifest is referenced while the next one is awaited.
  const take = async ({ row, outcome }: PendingRead<TManifest, TRow>): Promise<void> => {
    const result = await outcome;
    if ('failure' in result) throw result.failure;
    if ('damage' in result) {
      damaged_keys.push(row.manifest_key);
      first_error ??= result.damage;
    } else if (result.manifest === undefined) {
      absent_keys.push(row.manifest_key);
    } else if (damaged_keys.length === 0 && absent_keys.length === 0) {
      visit(result.manifest, row);
    }
  };

  const pending: PendingRead<TManifest, TRow>[] = [];
  let entries_ahead = 0;
  let next = 0;
  while (next < rows.length || pending.length > 0) {
    while (next < rows.length && pending.length < MAX_READS_AHEAD) {
      const row = rows[next]!;
      if (pending.length > 0 && entries_ahead + row.entry_count > MAX_ENTRIES_AHEAD) break;
      pending.push({ row, outcome: read_outcome(row.manifest_key, read) });
      entries_ahead += row.entry_count;
      next++;
    }
    const oldest = pending.shift()!;
    await take(oldest);
    entries_ahead -= oldest.row.entry_count;
  }
  return { refused_keys: [...damaged_keys, ...absent_keys.sort()], first_error };
}

/** Settles one read without rejecting, since a read ahead may fail before anything awaits it. */
async function read_outcome<TManifest>(
  key: string,
  read: (key: string) => Promise<TManifest | undefined>,
): Promise<ReadOutcome<TManifest>> {
  try {
    return { manifest: await read(key) };
  } catch (err) {
    return err instanceof UnreadableContentError ? { damage: err } : { failure: err };
  }
}
