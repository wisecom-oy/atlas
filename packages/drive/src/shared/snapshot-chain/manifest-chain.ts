import { DriveSnapshotFold } from '@/shared/snapshot-chain/snapshot-chain-fold';
import type { DriveChainEntry } from '@/shared/snapshot-chain/snapshot-chain-fold';
import {
  visit_drive_manifest_chain,
  type DriveManifestLookup,
} from '@/shared/snapshot-chain/manifest-chain-loader';
import type {
  ChainReadOptions,
  ChainReadReport,
  SnapshotChainLink,
  TenantContext,
} from '@wisecom/atlas-types';
import type { DriveManifestEntry } from '@/drive-ports';
import { is_file_entry } from '@/shared/manifest-entries/entry-kind';

export type { DriveManifestLookup };

/** What the fold needs from a manifest, which is all either provider's manifest has to supply. */
export interface DriveChainManifest extends SnapshotChainLink {
  readonly snapshot_id: string;
  readonly created_at: Date;
  readonly entries: readonly DriveManifestEntry[];
}

export type DriveChainEntryRow = DriveChainEntry<DriveManifestEntry>;

/** A resolved snapshot: its manifest, the folded entries, and damaged manifests it did not need. */
export interface DriveChainResolution<TManifest> {
  readonly manifest: TManifest;
  readonly entries: DriveChainEntryRow[];
  /** Damaged manifests newer than the target, which its chain never reads (issue #631). */
  readonly unreadable_keys: string[];
  /** Snapshots the chain went on without, and whether it could be checked for them. */
  readonly chain_report: ChainReadReport;
}

/**
 * Resolves a snapshot to the newest state of every file the owner had at that point.
 *
 * A drive manifest holds one delta, so reading it alone loses every file that last changed in an
 * earlier run (issue #173). The chain is the target plus every older manifest of the owner, folded
 * newest first, one manifest at a time, and refused when one it needs is damaged (issue #631)
 * or missing (issue #1217). `options` can allow a missing one.
 */
export async function load_drive_chain_entries<TManifest extends DriveChainManifest>(
  manifests: DriveManifestLookup<TManifest>,
  ctx: TenantContext,
  owner_id: string,
  snapshot_id: string,
  options: ChainReadOptions = {},
): Promise<DriveChainResolution<TManifest>> {
  const fold = new DriveSnapshotFold<DriveManifestEntry>();
  const { target, unreadable_keys, chain_report } = await visit_drive_manifest_chain(
    manifests,
    ctx,
    owner_id,
    snapshot_id,
    (manifest) => fold.add(manifest),
    options,
  );
  return { manifest: target, entries: fold.entries, unreadable_keys, chain_report };
}

/**
 * The files a restore or export can write: drops tombstones, folder entries and files with no
 * stored blob.
 */
export function restorable_entries(entries: readonly DriveChainEntryRow[]): DriveManifestEntry[] {
  return entries
    .filter(
      ({ entry }) => entry.change_type !== 'deleted' && is_file_entry(entry) && entry.storage_key,
    )
    .map(({ entry }) => entry);
}

/**
 * The live folder entries: what a restore applies besides file content. A folder entry exists
 * only while the folder carried metadata of its own, such as non-inherited permissions.
 */
export function restorable_item_metadata_entries(
  entries: readonly DriveChainEntryRow[],
): DriveManifestEntry[] {
  return entries
    .filter(({ entry }) => entry.change_type !== 'deleted' && !is_file_entry(entry))
    .map(({ entry }) => entry);
}
