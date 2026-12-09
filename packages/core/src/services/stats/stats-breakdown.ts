/**
 * Month keys and sorted breakdown rows shared by the stats aggregators: the Outlook summary rows,
 * and the Contacts and Calendar full snapshots.
 */

import type { FolderStats, MonthlyBreakdown } from '@wisecom/atlas-types';

/** Formats a Date as a "YYYY-MM" string for monthly grouping. */
export function to_month_key(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/** Converts the monthly accumulator map into a sorted MonthlyBreakdown array. */
export function build_sorted_breakdown(
  monthly: Map<
    string,
    { snapshots: number; messages: number; size: number; att_count: number; att_size: number }
  >,
): MonthlyBreakdown[] {
  const result: MonthlyBreakdown[] = [];

  for (const [month, data] of monthly) {
    result.push({
      month,
      snapshot_count: data.snapshots,
      message_count: data.messages,
      size_bytes: data.size,
      attachment_count: data.att_count,
      attachment_size_bytes: data.att_size,
    });
  }

  return result.sort((a, b) => a.month.localeCompare(b.month));
}

/** Converts the folder accumulator map into an alphabetically sorted FolderStats array. */
export function build_sorted_folders(
  folder_map: Map<string, { messages: number; size: number; att_count: number; att_size: number }>,
): FolderStats[] {
  const result: FolderStats[] = [];

  for (const [folder_id, data] of folder_map) {
    result.push({
      folder_id,
      message_count: data.messages,
      total_size_bytes: data.size,
      attachment_count: data.att_count,
      attachment_size_bytes: data.att_size,
    });
  }

  return result.sort((a, b) => a.folder_id.localeCompare(b.folder_id));
}
