import { logger } from '@wisecom/atlas-core';
import { DataTable, type TableColumn } from '@/ui/components/data-table';
import { render_static_view } from '@/ui/render';

/** One calendar or contact folder in a status report. */
export interface ContainerStatusItem {
  readonly name: string;
  readonly has_backup: boolean;
  readonly pending_new: number;
  readonly pending_removed: number;
  readonly is_up_to_date: boolean;
  readonly peek_error?: string | undefined;
}

/** Workload-agnostic shape of a Calendar or Contacts status result. */
export interface ContainerStatusReport {
  /** `Calendars` or `Contacts`, the subject of the verdict line. */
  readonly subject: string;
  /** `Calendar` or `Folder`, the table header and the noun in the verdict. */
  readonly item_label: string;
  readonly last_backup_at: Date | undefined;
  readonly last_snapshot_id: string | undefined;
  readonly is_up_to_date: boolean;
  readonly total_pending_changes: number;
  readonly items: readonly ContainerStatusItem[];
}

interface ContainerStatusRow {
  name: string;
  status: string;
  status_color: string;
  pending: string;
  pending_color: string;
}

/** Prints the last backup, a table with one row per calendar or folder, and an overall verdict. */
export async function print_container_status(report: ContainerStatusReport): Promise<void> {
  if (report.last_backup_at) {
    const ts = report.last_backup_at.toISOString().replace('T', ' ').slice(0, 16);
    logger.info(`Last backup: ${ts} (${report.last_snapshot_id ?? 'unknown'})\n`);
  } else {
    logger.warn('No previous backup found for this mailbox.\n');
  }

  const columns: TableColumn<ContainerStatusRow>[] = [
    { key: 'name', header: report.item_label, max_width: 30 },
    { key: 'status', header: 'Status', color: (row) => row.status_color },
    { key: 'pending', header: 'Pending', color: (row) => row.pending_color },
  ];
  await render_static_view(
    <DataTable columns={columns} rows={report.items.map(build_container_status_row)} />,
  );

  for (const item of report.items) {
    if (item.peek_error !== undefined) logger.warn(`${item.name}: ${item.peek_error}`);
  }
  print_container_verdict(report);
}

/** Derives the status and pending cells, and their colors, for one calendar or folder. */
function build_container_status_row(item: ContainerStatusItem): ContainerStatusRow {
  if (!item.has_backup) {
    return {
      name: item.name,
      status: 'never backed up',
      status_color: 'yellow',
      pending: '-',
      pending_color: 'gray',
    };
  }
  if (item.peek_error !== undefined) {
    return {
      name: item.name,
      status: 'peek failed',
      status_color: 'red',
      pending: '?',
      pending_color: 'gray',
    };
  }
  const total = item.pending_new + item.pending_removed;
  return {
    name: item.name,
    status: item.is_up_to_date ? 'up-to-date' : `${total} change(s)`,
    status_color: item.is_up_to_date ? 'green' : 'red',
    pending: String(total),
    pending_color: item.is_up_to_date ? 'green' : 'red',
  };
}

function print_container_verdict(report: ContainerStatusReport): void {
  if (report.is_up_to_date) {
    logger.success(`${report.subject} are up to date -- no pending changes.`);
    return;
  }
  const noun = report.item_label.toLowerCase();
  const never_backed_up = report.items.filter((item) => !item.has_backup).length;
  const failed_peeks = report.items.filter((item) => item.peek_error !== undefined).length;
  const parts: string[] = [];
  if (report.total_pending_changes > 0) {
    parts.push(`${report.total_pending_changes} pending change(s)`);
  }
  if (never_backed_up > 0) parts.push(`${never_backed_up} ${noun}(s) never backed up`);
  if (failed_peeks > 0) parts.push(`${failed_peeks} ${noun}(s) could not be checked`);
  logger.info(`Overall: ${parts.join(', ')} across ${report.items.length} ${noun}(s)`);
}
