import type { MailFolder, ManifestEntry, RemovedObjectRun } from '@wisecom/atlas-types';
import type { RunChain } from '@/services/backup/run-object-count';
import { read_manifest_or_undefined } from '@/services/catalog/chain-counts';
import { SnapshotChainMerge } from '@/services/shared/snapshot-chain-merge';

/** What a run that captured every mail folder read, for a comparison with the chain it extends. */
export interface CompleteRunReads {
  readonly folders: readonly MailFolder[];
  readonly entries: readonly ManifestEntry[];
  /** The folders whose read listed everything they hold. */
  readonly folders_read_in_full: ReadonlySet<string>;
  /** Folders that earlier runs read in full, and when, that were not compared yet. */
  readonly uncompared_full_reads: Readonly<Record<string, string>>;
}

/** Removals in the form a manifest stores them. */
export interface FolderRemovals {
  readonly object_ids: string[];
  readonly runs: RemovedObjectRun[];
}

/**
 * Finds the messages the chain still shows in a folder although a full read of it, by this run or
 * since the message was stored, did not list them (issue #1165). A full read starts a new delta
 * link, so Graph never reports these messages as removed.
 *
 * A message that moved is listed by its new folder instead, so only a run that captured every mail
 * folder may ask.
 */
export async function find_unreported_deletions(
  chain: RunChain,
  reads: CompleteRunReads,
): Promise<FolderRemovals> {
  const has_full_read =
    reads.folders_read_in_full.size > 0 || Object.keys(reads.uncompared_full_reads).length > 0;
  if (chain.rows.length === 0 || !has_full_read) return { object_ids: [], runs: [] };
  const listed_ids = new Set(reads.entries.map((entry) => entry.object_id));
  const had_to_be_listed = full_read_rule(reads);
  const by_folder = new Map<string | undefined, string[]>();
  for (const { entry, stored_at } of await stored_messages(chain)) {
    if (listed_ids.has(entry.object_id) || !had_to_be_listed(entry, stored_at)) continue;
    const object_ids = by_folder.get(entry.folder_id);
    if (object_ids) object_ids.push(entry.object_id);
    else by_folder.set(entry.folder_id, [entry.object_id]);
  }
  return {
    object_ids: [...by_folder.values()].flat(),
    runs: [...by_folder].map(([folder_id, ids]) => ({
      count: ids.length,
      ...(folder_id && { folder_id }),
    })),
  };
}

/** The chain's live messages and when each was stored, from its manifests read one at a time. */
async function stored_messages(
  chain: RunChain,
): Promise<{ entry: ManifestEntry; stored_at: Date }[]> {
  const merge = new SnapshotChainMerge();
  const created_at: Date[] = [];
  const carried_ids = new Set<string>();
  for (const { manifest_key } of chain.rows) {
    const manifest = await read_manifest_or_undefined(chain, manifest_key);
    if (manifest === undefined) continue;
    merge.add(manifest);
    created_at.push(manifest.created_at);
    for (const object_id of manifest.carried_object_ids ?? []) carried_ids.add(object_id);
    // A prune's baseline holds everything older manifests do.
    if (manifest.open_locations !== undefined) break;
  }
  return Array.from(merge.located_entries(), ({ entry, position }) => ({
    entry,
    // The run that carried a message over did not list it, so its own full read has to be compared.
    stored_at: carried_ids.has(entry.object_id) ? new Date(0) : created_at[position]!,
  }));
}

/** Decides whether a full read had to list a stored message if it were still in its folder. */
function full_read_rule(
  reads: CompleteRunReads,
): (entry: ManifestEntry, stored_at: Date) => boolean {
  const selected = new Set(reads.folders.map((folder) => folder.folder_id));
  const read_everything =
    reads.folders.length > 0 &&
    reads.folders.every((folder) => reads.folders_read_in_full.has(folder.folder_id));
  const read_recoverable = reads.folders.some((folder) => folder.is_recoverable_items === true);
  return ({ folder_id, recoverable_items }, stored_at) => {
    const full_read_at = folder_id && reads.uncompared_full_reads[folder_id];
    if (full_read_at && stored_at.getTime() < Date.parse(full_read_at)) return true;
    if (folder_id && selected.has(folder_id)) return reads.folders_read_in_full.has(folder_id);
    // The folder itself is gone, unless it is in Recoverable Items and the run left those out.
    return read_everything && (read_recoverable || recoverable_items !== true);
  };
}
