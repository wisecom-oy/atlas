import type { FullSnapshotStatsInput } from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import type {
  ContactFolderStats,
  ContactManifestEntry,
  ContactsMailboxStats,
  ContactsSnapshotManifest,
} from '@wisecom/atlas-types';
import { folder_label } from '@/services/shared/folder-label';

/** The counts a folder row, and the mailbox, add up. */
interface ContactTotals {
  contact_count: number;
  total_size_bytes: number;
  photo_count: number;
  photo_size_bytes: number;
}

/**
 * One mailbox's Contacts statistics: the history from its summary rows, and the totals of its
 * newest snapshot per folder. The newest snapshot holds every contact the mailbox had at that run.
 */
export function aggregate_contacts_stats(
  input: FullSnapshotStatsInput<ContactsSnapshotManifest>,
): Omit<ContactsMailboxStats, 'aggregation_us'> {
  const folders = input.newest === undefined ? [] : folder_rows(input.newest);
  const totals = sum_folder_totals(folders);
  return {
    ...input.history,
    total_contacts: totals.contact_count,
    total_size_bytes: totals.total_size_bytes,
    photo_count: totals.photo_count,
    photo_size_bytes: totals.photo_size_bytes,
    folders,
    monthly_breakdown: input.months.map(({ item_count, ...month }) => ({
      ...month,
      contact_count: item_count,
    })),
  };
}

/**
 * One row per folder the snapshot recorded, in its order, then one for any folder a contact names
 * that the list lacks, labelled with its ID.
 */
function folder_rows(manifest: ContactsSnapshotManifest): ContactFolderStats[] {
  const rows = new Map<string, { folder_name: string } & ContactTotals>();
  for (const folder of manifest.folders) {
    rows.set(folder.folder_id, { folder_name: folder_label(folder), ...empty_totals() });
  }
  for (const entry of manifest.entries) {
    let row = rows.get(entry.folder_id);
    if (row === undefined) {
      row = { folder_name: entry.folder_id, ...empty_totals() };
      rows.set(entry.folder_id, row);
    }
    add_totals(row, contact_totals(entry));
  }
  return [...rows.entries()].map(([folder_id, row]) => ({ folder_id, ...row }));
}

/** One contact's contribution: itself, its bytes, and its photo when the backup captured one. */
function contact_totals(entry: ContactManifestEntry): ContactTotals {
  const has_photo = entry.photo_storage_key !== undefined;
  const photo_size_bytes = has_photo ? (entry.photo_size_bytes ?? 0) : 0;
  return {
    contact_count: 1,
    total_size_bytes: entry.size_bytes + photo_size_bytes,
    photo_count: has_photo ? 1 : 0,
    photo_size_bytes,
  };
}

function sum_folder_totals(rows: readonly ContactFolderStats[]): ContactTotals {
  const totals = empty_totals();
  for (const row of rows) add_totals(totals, row);
  return totals;
}

function add_totals(target: ContactTotals, add: Readonly<ContactTotals>): void {
  target.contact_count += add.contact_count;
  target.total_size_bytes += add.total_size_bytes;
  target.photo_count += add.photo_count;
  target.photo_size_bytes += add.photo_size_bytes;
}

function empty_totals(): ContactTotals {
  return { contact_count: 0, total_size_bytes: 0, photo_count: 0, photo_size_bytes: 0 };
}
