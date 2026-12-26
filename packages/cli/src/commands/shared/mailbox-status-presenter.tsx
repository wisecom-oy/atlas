import { logger } from '@wisecom/atlas-core';
import { DataTable, type TableColumn } from '@/ui/components/data-table';
import { render_static_view } from '@/ui/render';

/** One Outlook folder, calendar or contact folder in a status report. */
export interface StatusReportItem {
  readonly name: string;
  readonly has_backup: boolean;
  readonly pending_new: number;
  readonly pending_removed: number;
  /** The peek stopped at its page cap, so the count is a lower bound and prints as `N+`. */
  readonly pending_capped: boolean;
  /** Graph rejected the stored delta link, so the next backup reads the item in full. */
  readonly checkpoint_expired?: boolean;
  readonly is_up_to_date: boolean;
  readonly peek_error?: string | undefined;
}

/** The workload-agnostic shape of an Outlook, Calendar or Contacts status result. */
export interface StatusReport {
  /** The verdict's subject and verb: `Mailbox is`, `Calendars are` or `Contacts are`. */
  readonly subject: string;
  /** `Folder` or `Calendar`: the table header, and in lower case the noun in the verdict. */
  readonly item_label: string;
  readonly last_backup_at: Date | undefined;
  readonly last_snapshot_id: string | undefined;
  readonly is_up_to_date: boolean;
  readonly total_pending_changes: number;
  /** Any item's count is a lower bound, so the total is one too. */
  readonly pending_capped: boolean;
  /** The count the verdict ends with, "across N folder(s)". */
  readonly total_items: number;
  readonly items: readonly StatusReportItem[];
}

interface StatusReportRow {
  name: string;
  status: string;
  status_color: string;
  pending: string;
  pending_color: string;
}

/** Prints the last backup, a table with one row per item, any peek failures, and a verdict. */
export async function print_status_report(report: StatusReport): Promise<void> {
  if (report.last_backup_at) {
    const ts = report.last_backup_at.toISOString().replace('T', ' ').slice(0, 16);
    logger.info(`Last backup: ${ts} (${report.last_snapshot_id ?? 'unknown'})\n`);
  } else {
    logger.warn('No previous backup found for this mailbox.\n');
  }

  const columns: TableColumn<StatusReportRow>[] = [
    { key: 'name', header: report.item_label, max_width: 26 },
    { key: 'status', header: 'Status', color: (row) => row.status_color },
    { key: 'pending', header: 'Pending', color: (row) => row.pending_color },
  ];
  await render_static_view(
    <DataTable columns={columns} rows={report.items.map(build_status_report_row)} />,
  );

  for (const item of report.items) {
    if (item.peek_error !== undefined) logger.warn(`${item.name}: ${item.peek_error}`);
  }
  print_status_verdict(report);
}

/** Formats a pending count, marking a lower bound with `+`. */
function format_pending(count: number, capped: boolean): string {
  return capped ? `${count}+` : String(count);
}

/**
 * Whether the page cap stopped the read before it found a change. Its count of `0+` says neither
 * that something is pending nor that nothing is, so it gets a status of its own (issue #1141).
 */
function is_unfinished_without_change(item: StatusReportItem): boolean {
  return (
    item.pending_capped &&
    item.checkpoint_expired !== true &&
    item.pending_new + item.pending_removed === 0
  );
}

/** Derives the status and pending cells, and their colours, for one item. */
function build_status_report_row(item: StatusReportItem): StatusReportRow {
  const name = item.name;
  if (!item.has_backup) {
    return { name, ...cells('never backed up', 'yellow', '-', 'gray') };
  }
  if (item.peek_error !== undefined) {
    return { name, ...cells('peek failed', 'red', '?', 'gray') };
  }
  const total = format_pending(item.pending_new + item.pending_removed, item.pending_capped);
  if (item.checkpoint_expired === true) {
    return { name, ...cells('checkpoint expired, full re-read pending', 'yellow', total, 'red') };
  }
  if (is_unfinished_without_change(item)) {
    return { name, ...cells('not fully checked', 'yellow', total, 'yellow') };
  }
  if (item.is_up_to_date) return { name, ...cells('up-to-date', 'green', total, 'green') };
  return { name, ...cells(`${total} change(s)`, 'red', total, 'red') };
}

/** One row's status and pending cells with their colours. */
function cells(
  status: string,
  status_color: string,
  pending: string,
  pending_color: string,
): Omit<StatusReportRow, 'name'> {
  return { status, status_color, pending, pending_color };
}

function print_status_verdict(report: StatusReport): void {
  if (report.is_up_to_date) {
    logger.success(`${report.subject} up to date -- no pending changes.`);
    return;
  }
  const noun = report.item_label.toLowerCase();
  const count = (match: (item: StatusReportItem) => boolean): number =>
    report.items.filter(match).length;
  const never_backed_up = count((item) => !item.has_backup);
  const expired = count((item) => item.checkpoint_expired === true);
  const unfinished = count(is_unfinished_without_change);
  const failed_peeks = count((item) => item.peek_error !== undefined);
  const parts: string[] = [];
  if (report.total_pending_changes > 0) {
    const total = format_pending(report.total_pending_changes, report.pending_capped);
    parts.push(`${total} pending change(s)`);
  }
  if (unfinished > 0) parts.push(`${unfinished} ${noun}(s) not fully checked`);
  if (expired > 0) parts.push(`${expired} ${noun}(s) with an expired checkpoint`);
  if (never_backed_up > 0) parts.push(`${never_backed_up} ${noun}(s) never backed up`);
  if (failed_peeks > 0) parts.push(`${failed_peeks} ${noun}(s) could not be checked`);
  logger.info(`Overall: ${parts.join(', ')} across ${report.total_items} ${noun}(s)`);
}
