import type { FullSnapshotStatsInput } from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import {
  group_container_totals,
  type GroupedContainerTotals,
  type ItemTotals,
} from '@wisecom/atlas-core/services/stats/full-snapshot-container-totals';
import type {
  ContactFolderStats,
  ContactManifestEntry,
  ContactsMailboxStats,
  ContactsSnapshotManifest,
} from '@wisecom/atlas-types';
import { folder_label } from '@/services/shared/folder-label';

/**
 * One mailbox's Contacts statistics: the history from its summary rows, and the totals of its
 * newest snapshot per folder. The newest snapshot holds every contact the mailbox had at that run.
 */
export function aggregate_contacts_stats(
  input: FullSnapshotStatsInput<ContactsSnapshotManifest>,
): Omit<ContactsMailboxStats, 'aggregation_us'> {
  const grouped = group_folder_totals(input.newest);
  return {
    ...input.history,
    total_contacts: grouped.totals.item_count,
    total_size_bytes: grouped.totals.total_size_bytes,
    photo_count: grouped.totals.extra_count,
    photo_size_bytes: grouped.totals.extra_size_bytes,
    folders: grouped.rows.map((row): ContactFolderStats => ({
      folder_id: row.id,
      folder_name: row.name,
      contact_count: row.item_count,
      total_size_bytes: row.total_size_bytes,
      photo_count: row.extra_count,
      photo_size_bytes: row.extra_size_bytes,
    })),
    monthly_breakdown: input.months.map(({ item_count, ...month }) => ({
      ...month,
      contact_count: item_count,
    })),
  };
}

/** Groups the newest snapshot's contacts by folder; nothing when there is no snapshot. */
function group_folder_totals(
  manifest: ContactsSnapshotManifest | undefined,
): GroupedContainerTotals {
  return group_container_totals(
    manifest?.folders.map((f) => ({ id: f.folder_id, name: folder_label(f) })) ?? [],
    manifest?.entries.map(contact_totals) ?? [],
  );
}

/** One contact's contribution: its bytes and its photo when the backup captured one. */
function contact_totals(entry: ContactManifestEntry): ItemTotals {
  const has_photo = entry.photo_storage_key !== undefined;
  return {
    container_id: entry.folder_id,
    size_bytes: entry.size_bytes,
    extra_count: has_photo ? 1 : 0,
    extra_size_bytes: has_photo ? (entry.photo_size_bytes ?? 0) : 0,
  };
}
