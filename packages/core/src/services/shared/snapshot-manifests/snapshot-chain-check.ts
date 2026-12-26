import type {
  ChainReadOptions,
  ChainReadReport,
  ReadableSnapshotSummaries,
  SnapshotChainLink,
  SnapshotSummary,
} from '@wisecom/atlas-types';
import { SnapshotChainGapError, UnreadableContentError } from '@wisecom/atlas-types';
import { logger } from '@/utils/logger';

/** A manifest as the chain check reads it. */
export type LinkedManifest = SnapshotChainLink & Pick<SnapshotSummary, 'snapshot_id'>;

/** An owner's snapshots as its summary index lists them. */
type OwnerSnapshots = ReadableSnapshotSummaries<
  Pick<SnapshotSummary, 'snapshot_id' | 'manifest_key' | 'builds_on'>
>;

/** The snapshot a chain is read for, and how errors name its workload. */
export interface CheckedSnapshot {
  readonly workload: string;
  readonly snapshot_id: string;
}

/** The snapshot id a manifest key ends in. */
export function snapshot_id_of_key(manifest_key: string): string {
  return manifest_key.slice(manifest_key.lastIndexOf('/') + 1).replace(/\.json$/, '');
}

/**
 * Looks for snapshots that a chain builds on and whose manifests are gone (issue #1217). Give it
 * the chain's manifests newest first, as they are read. It looks no further than the first one that
 * starts a chain, because nothing older is needed there.
 *
 * A manifest counts as present when its key is listed, whatever its time or state, so snapshots of
 * one instant and a clock that ran backwards show no gap.
 *
 * A missing snapshot counts as a gap only when the row of the snapshot that builds on it has the
 * link too. Releases up to 7.6.1 keep a manifest's link but drop it from every row they rewrite,
 * and their prune removes the snapshot a baseline links to after folding it in. A row rebuilt from
 * its manifest leaves such a link out too. A link without its row may therefore point at a snapshot
 * that is no longer needed, and is only suspected.
 */
export class SnapshotChainCheck {
  private readonly _present: ReadonlySet<string>;
  private readonly _linked_rows: ReadonlySet<string>;
  private readonly _missing = new Set<string>();
  private readonly _suspected = new Set<string>();
  private readonly _replaced = new Set<string>();
  private _unrecorded = false;
  private _at_start = false;

  constructor(private readonly _listing: OwnerSnapshots) {
    this._present = present_snapshot_ids(_listing);
    this._linked_rows = new Set(
      _listing.summaries
        .filter((row) => typeof row.builds_on === 'string')
        .map((row) => row.snapshot_id),
    );
  }

  /** Adds the chain's next older manifest. */
  add({ snapshot_id, builds_on, replaced_snapshot_ids }: LinkedManifest): void {
    if (this._at_start) return;
    for (const id of replaced_snapshot_ids ?? []) this._replaced.add(id);
    if (builds_on === null) this._at_start = true;
    else if (builds_on === undefined) this._unrecorded = true;
    else if (this._present.has(builds_on)) return;
    else if (this._linked_rows.has(snapshot_id)) this._missing.add(builds_on);
    else this._suspected.add(builds_on);
  }

  /**
   * Refuses the chain when a snapshot is missing, unless the caller allows an incomplete result.
   * Otherwise reports what the read has to say about it.
   *
   * @throws SnapshotChainGapError naming every missing snapshot.
   */
  settle(target: CheckedSnapshot, { allow_incomplete }: ChainReadOptions = {}): ChainReadReport {
    const missing = this.missing_ids();
    if (missing.length > 0 && allow_incomplete !== true) throw this.refusal(target, missing);
    this.warn_of_suspected(target);
    return {
      ...(missing.length > 0 && { missing_snapshot_ids: missing }),
      ...(missing.length === 0 && !this.is_complete() && { chain_unverified: true }),
    };
  }

  /**
   * The links of the baseline a prune folds this chain into. A complete chain becomes a start. One
   * with a missing snapshot goes on naming it, so a prune never makes a gap look closed. One that
   * could not be checked records nothing. `linked_ids` are the snapshots that newer kept ones build
   * on; those among the `folded_ids` are remembered as replaced.
   */
  baseline_link(
    folded_ids: ReadonlySet<string>,
    linked_ids: readonly string[],
  ): Pick<SnapshotChainLink, 'builds_on' | 'replaced_snapshot_ids'> {
    const builds_on = this.missing_ids()[0] ?? (this.is_complete() ? null : undefined);
    const replaced = [...new Set([...this._replaced, ...linked_ids.filter(is_in(folded_ids))])];
    return {
      ...(builds_on !== undefined && { builds_on }),
      ...(replaced.length > 0 && { replaced_snapshot_ids: replaced }),
    };
  }

  private missing_ids(): string[] {
    return [...this._missing].filter((id) => !this._replaced.has(id));
  }

  private suspected_ids(): string[] {
    return [...this._suspected].filter((id) => !this._replaced.has(id));
  }

  /** Whether the chain reached its start and every link on the way was recorded and present. */
  private is_complete(): boolean {
    return (
      this._at_start &&
      !this._unrecorded &&
      this.suspected_ids().length === 0 &&
      this.missing_ids().length === 0
    );
  }

  private refusal({ workload, snapshot_id }: CheckedSnapshot, missing: string[]): Error {
    const key = this._listing.summaries[0]?.manifest_key ?? '';
    const directory = key.slice(0, key.lastIndexOf('/') + 1);
    return new SnapshotChainGapError(
      `Snapshot ${snapshot_id} cannot be resolved: ` +
        `${missing.length} older ${workload} snapshot(s) its chain builds on are missing`,
      missing,
      missing.map((id) => `${directory}${id}.json`),
    );
  }

  private warn_of_suspected({ workload, snapshot_id }: CheckedSnapshot): void {
    const suspected = this.suspected_ids();
    if (suspected.length === 0) return;
    logger.warn(
      `Snapshot ${snapshot_id} may be incomplete: the ${workload} snapshot(s) ` +
        `${suspected.join(', ')} in its chain are gone. Whether they are still needed is not ` +
        'known, because an older Atlas release rewrote the snapshot index or the index was ' +
        'lost. A backup with --full starts a chain that does not need them',
    );
  }
}

/**
 * Finds the snapshots that an owner's newest chain builds on and whose manifests are gone, newest
 * first, from the summary rows alone. A normal run therefore costs no request. Only the manifest
 * of a row that shows a gap is read, since a run killed between a baseline and its row leaves the
 * row behind the manifest, and then that of the chain's start, which names what a prune replaced.
 */
export async function find_missing_chain_links(
  listing: OwnerSnapshots,
  read_manifest: (manifest_key: string) => Promise<SnapshotChainLink | undefined>,
): Promise<string[]> {
  const present = present_snapshot_ids(listing);
  const missing = new Set<string>();
  for (const row of listing.summaries) {
    const { builds_on } = row;
    if (builds_on === undefined || (builds_on !== null && present.has(builds_on))) continue;
    if (builds_on === null && missing.size === 0) break;
    const link = await stored_link(row, read_manifest);
    for (const id of link?.replaced_snapshot_ids ?? []) missing.delete(id);
    if (link?.builds_on === null) break;
    if (link?.builds_on !== undefined && !present.has(link.builds_on)) missing.add(link.builds_on);
  }
  return [...missing];
}

/** The link the manifest itself holds, or the row's when the manifest cannot be read. */
async function stored_link(
  row: Pick<SnapshotSummary, 'manifest_key' | 'builds_on'>,
  read_manifest: (manifest_key: string) => Promise<SnapshotChainLink | undefined>,
): Promise<SnapshotChainLink | undefined> {
  try {
    return await read_manifest(row.manifest_key);
  } catch (err) {
    if (err instanceof UnreadableContentError) return { builds_on: row.builds_on };
    throw err;
  }
}

function is_in(ids: ReadonlySet<string>): (id: string) => boolean {
  return (id) => ids.has(id);
}

function present_snapshot_ids(listing: OwnerSnapshots): Set<string> {
  return new Set([
    ...listing.summaries.map((row) => row.snapshot_id),
    ...listing.unreadable_keys.map(snapshot_id_of_key),
  ]);
}
