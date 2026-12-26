import type { TenantContext } from '@wisecom/atlas-types';
import type { ReferencedSnapshot } from '@wisecom/atlas-core/services/shared/retention-extension/extend-snapshot-retention';
import { select_needed_snapshots } from '@wisecom/atlas-core/services/shared/snapshot-manifests/chain-manifest-reads';
import type { DriveFileVersionIndexView } from '@/drive-ports';
import {
  load_drive_chain_entries,
  type DriveChainManifest,
  type DriveManifestLookup,
} from '@/shared/snapshot-chain/manifest-chain';
import type { DriveStorageKeys } from '@/shared/storage-keys';

/** One drive owner or site, and what a run left as its newest snapshot. */
export interface DriveSnapshotReferenceSource<M extends DriveChainManifest> {
  readonly ctx: TenantContext;
  readonly keys: DriveStorageKeys;
  /** The normalized owner or site id. */
  readonly owner_id: string;
  readonly manifests: DriveManifestLookup<M>;
  /** One index object; undefined when absent, `UnreadableContentError` when damaged. */
  readonly read_index_object: (key: string) => Promise<DriveFileVersionIndexView[] | undefined>;
  /** The manifest the run wrote; undefined when nothing changed. */
  readonly written: M | undefined;
  /** The newest snapshot before the run. */
  readonly previous_snapshot_id: string | undefined;
}

/**
 * What the owner's newest snapshot references: the manifests, entry parts and run version indexes
 * of its chain, the content of every live file, and the file versions its own run recorded.
 *
 * Versions older snapshots recorded stay out. They are history the newest snapshot does not
 * restore, and extending them for ever would keep a prune from ever removing them.
 */
export function drive_snapshot_references<M extends DriveChainManifest>(
  source: DriveSnapshotReferenceSource<M>,
): ReferencedSnapshot | undefined {
  const { written, previous_snapshot_id } = source;
  const snapshot_id = written?.snapshot_id ?? previous_snapshot_id;
  if (snapshot_id === undefined) return undefined;
  const run_versions = (): Promise<string[]> => recorded_versions(source, snapshot_id);
  return {
    snapshot_id,
    previous_snapshot_id,
    documents: () => chain_documents(source, snapshot_id),
    content: async () => [...(await live_content(source, snapshot_id)), ...(await run_versions())],
    added_content: async () =>
      written === undefined
        ? []
        : [...written.entries.map((entry) => entry.storage_key), ...(await run_versions())],
  };
}

/** The manifests of the snapshot's chain, with the entry parts and run indexes beside them. */
async function chain_documents<M extends DriveChainManifest>(
  { ctx, keys, owner_id, manifests }: DriveSnapshotReferenceSource<M>,
  snapshot_id: string,
): Promise<string[]> {
  const { summaries } = await manifests.list_snapshot_summaries(ctx, owner_id);
  const chain = select_needed_snapshots(summaries, snapshot_id);
  const run_indexes = new Set(chain.map((row) => keys.run_index_key(owner_id, row.snapshot_id)));
  const parts_prefix = keys.manifest_parts_prefix_for(owner_id);
  const chain_ids = new Set(chain.map((row) => row.snapshot_id));
  const stored_indexes = await ctx.storage.list(`${keys.index_prefix_for(owner_id)}runs/`);
  const stored_parts = await ctx.storage.list(parts_prefix);
  return [
    ...chain.map((row) => row.manifest_key),
    ...stored_indexes.filter((key) => run_indexes.has(key)),
    ...stored_parts.filter((key) => chain_ids.has(key.slice(parts_prefix.length).split('/')[0]!)),
  ];
}

/** The content of every file the snapshot holds, from its whole chain. */
async function live_content<M extends DriveChainManifest>(
  { ctx, owner_id, manifests }: DriveSnapshotReferenceSource<M>,
  snapshot_id: string,
): Promise<(string | undefined)[]> {
  // The backup already warned of a gap. What is left of the chain is still worth locking.
  const { entries } = await load_drive_chain_entries(manifests, ctx, owner_id, snapshot_id, {
    allow_incomplete: true,
  });
  return entries
    .filter(({ entry }) => entry.change_type !== 'deleted')
    .map(({ entry }) => entry.storage_key);
}

/** The blobs of every version row the snapshot's own run recorded. */
async function recorded_versions<M extends DriveChainManifest>(
  { keys, owner_id, read_index_object }: DriveSnapshotReferenceSource<M>,
  snapshot_id: string,
): Promise<string[]> {
  const indexes = (await read_index_object(keys.run_index_key(owner_id, snapshot_id))) ?? [];
  return indexes.flatMap(({ versions }) => versions.flatMap((row) => row.storage_key ?? []));
}
