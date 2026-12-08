import type {
  Manifest,
  ManifestEntry,
  OutlookSnapshotAggregates,
  OutlookSnapshotSummary,
  ReadableSnapshotSummaries,
  SnapshotFolderTotals,
} from '@wisecom/atlas-types';

/**
 * The summary listing the index would answer for these manifests: each row carries the aggregates
 * the summary path reads, totalled from its manifest the way the Outlook writer totals them (#726).
 */
export function summary_listing(
  manifests: readonly Manifest[],
  unreadable_keys: string[] = [],
): ReadableSnapshotSummaries<OutlookSnapshotSummary> {
  const summaries: OutlookSnapshotSummary[] = manifests.map((manifest) => ({
    snapshot_id: manifest.snapshot_id,
    created_at: manifest.created_at,
    manifest_key: `manifests/${manifest.owner_id}/${manifest.snapshot_id}.json`,
    entry_count: manifest.entries.length,
    total_size_bytes: manifest.total_size_bytes,
    owner_id: manifest.owner_id,
    owner_email: manifest.owner_email,
    owner_display_name: manifest.owner_display_name,
    mailbox_purpose: manifest.mailbox_purpose,
    total_objects: manifest.total_objects,
    removed_count: manifest.removed_object_ids?.length ?? 0,
    aggregates: manifest_aggregates(manifest),
  }));
  return { summaries, unreadable_keys };
}

/**
 * The byte, attachment and per-folder totals of one manifest. Rows in the index carry no hashed ID
 * sets after #921, and stats never reads them, so they are left out.
 */
function manifest_aggregates(manifest: Manifest): OutlookSnapshotAggregates {
  const folders = new Map<string, SnapshotFolderTotals>();
  for (const entry of manifest.entries) {
    const folder_id = entry.folder_id ?? 'unknown';
    folders.set(folder_id, add_entry(folders.get(folder_id) ?? empty_folder(folder_id), entry));
  }
  const totals = [...folders.values()].sort((a, b) => a.folder_id.localeCompare(b.folder_id));
  return {
    entry_size_bytes: sum_of(totals, (folder) => folder.total_size_bytes),
    attachment_count: sum_of(totals, (folder) => folder.attachment_count),
    attachment_size_bytes: sum_of(totals, (folder) => folder.attachment_size_bytes),
    folders: totals,
  };
}

function add_entry(folder: SnapshotFolderTotals, entry: ManifestEntry): SnapshotFolderTotals {
  const attachments = entry.attachments ?? [];
  const attachment_bytes = attachments.reduce((sum, attachment) => sum + attachment.size_bytes, 0);
  return {
    folder_id: folder.folder_id,
    message_count: folder.message_count + 1,
    total_size_bytes: folder.total_size_bytes + entry.size_bytes + attachment_bytes,
    attachment_count: folder.attachment_count + attachments.length,
    attachment_size_bytes: folder.attachment_size_bytes + attachment_bytes,
  };
}

function empty_folder(folder_id: string): SnapshotFolderTotals {
  return {
    folder_id,
    message_count: 0,
    total_size_bytes: 0,
    attachment_count: 0,
    attachment_size_bytes: 0,
  };
}

function sum_of(
  folders: readonly SnapshotFolderTotals[],
  pick: (folder: SnapshotFolderTotals) => number,
): number {
  return folders.reduce((sum, folder) => sum + pick(folder), 0);
}
