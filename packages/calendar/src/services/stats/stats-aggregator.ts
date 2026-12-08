import type { FullSnapshotStatsInput } from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import type {
  CalendarEventEntry,
  CalendarMailboxStats,
  CalendarSnapshotManifest,
  CalendarStats,
} from '@wisecom/atlas-types';

/** The counts a calendar row, and the mailbox, add up. */
interface CalendarTotals {
  event_count: number;
  total_size_bytes: number;
  attachment_count: number;
  attachment_size_bytes: number;
}

/**
 * One mailbox's Calendar statistics: the history from its summary rows, and the totals of its
 * newest snapshot per calendar. The newest snapshot holds every event the mailbox had at that run.
 */
export function aggregate_calendar_stats(
  input: FullSnapshotStatsInput<CalendarSnapshotManifest>,
): Omit<CalendarMailboxStats, 'aggregation_us'> {
  const calendars = input.newest === undefined ? [] : calendar_rows(input.newest);
  const totals = sum_calendar_totals(calendars);
  return {
    ...input.history,
    total_events: totals.event_count,
    total_size_bytes: totals.total_size_bytes,
    attachment_count: totals.attachment_count,
    attachment_size_bytes: totals.attachment_size_bytes,
    calendars,
    monthly_breakdown: input.months.map(({ item_count, ...month }) => ({
      ...month,
      event_count: item_count,
    })),
  };
}

/**
 * One row per calendar the snapshot recorded, in its order, then one for any calendar an event
 * names that the list lacks, labelled with its ID.
 */
function calendar_rows(manifest: CalendarSnapshotManifest): CalendarStats[] {
  const rows = new Map<string, { calendar_name: string } & CalendarTotals>();
  for (const calendar of manifest.calendars) {
    rows.set(calendar.calendar_id, { calendar_name: calendar.display_name, ...empty_totals() });
  }
  for (const entry of manifest.entries) {
    let row = rows.get(entry.calendar_id);
    if (row === undefined) {
      row = { calendar_name: entry.calendar_id, ...empty_totals() };
      rows.set(entry.calendar_id, row);
    }
    add_totals(row, event_totals(entry));
  }
  return [...rows.entries()].map(([calendar_id, row]) => ({ calendar_id, ...row }));
}

/** One event's contribution: itself, its bytes, and its captured file attachments. */
function event_totals(entry: CalendarEventEntry): CalendarTotals {
  const attachments = entry.attachments ?? [];
  const attachment_size_bytes = attachments.reduce((sum, a) => sum + a.size_bytes, 0);
  return {
    event_count: 1,
    total_size_bytes: entry.size_bytes + attachment_size_bytes,
    attachment_count: attachments.length,
    attachment_size_bytes,
  };
}

function sum_calendar_totals(rows: readonly CalendarStats[]): CalendarTotals {
  const totals = empty_totals();
  for (const row of rows) add_totals(totals, row);
  return totals;
}

function add_totals(target: CalendarTotals, add: Readonly<CalendarTotals>): void {
  target.event_count += add.event_count;
  target.total_size_bytes += add.total_size_bytes;
  target.attachment_count += add.attachment_count;
  target.attachment_size_bytes += add.attachment_size_bytes;
}

function empty_totals(): CalendarTotals {
  return { event_count: 0, total_size_bytes: 0, attachment_count: 0, attachment_size_bytes: 0 };
}
