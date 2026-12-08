import type { FullSnapshotStatsInput } from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import {
  group_container_totals,
  type GroupedContainerTotals,
  type ItemTotals,
} from '@wisecom/atlas-core/services/stats/full-snapshot-container-totals';
import type {
  CalendarEventEntry,
  CalendarMailboxStats,
  CalendarSnapshotManifest,
  CalendarStats,
} from '@wisecom/atlas-types';

/**
 * One mailbox's Calendar statistics: the history from its summary rows, and the totals of its
 * newest snapshot per calendar. The newest snapshot holds every event the mailbox had at that run.
 */
export function aggregate_calendar_stats(
  input: FullSnapshotStatsInput<CalendarSnapshotManifest>,
): Omit<CalendarMailboxStats, 'aggregation_us'> {
  const grouped = group_calendar_totals(input.newest);
  return {
    ...input.history,
    total_events: grouped.totals.item_count,
    total_size_bytes: grouped.totals.total_size_bytes,
    attachment_count: grouped.totals.extra_count,
    attachment_size_bytes: grouped.totals.extra_size_bytes,
    calendars: grouped.rows.map((row): CalendarStats => ({
      calendar_id: row.id,
      calendar_name: row.name,
      event_count: row.item_count,
      total_size_bytes: row.total_size_bytes,
      attachment_count: row.extra_count,
      attachment_size_bytes: row.extra_size_bytes,
    })),
    monthly_breakdown: input.months.map(({ item_count, ...month }) => ({
      ...month,
      event_count: item_count,
    })),
  };
}

/** Groups the newest snapshot's events by calendar; nothing when there is no snapshot. */
function group_calendar_totals(
  manifest: CalendarSnapshotManifest | undefined,
): GroupedContainerTotals {
  return group_container_totals(
    manifest?.calendars.map((c) => ({ id: c.calendar_id, name: c.display_name })) ?? [],
    manifest?.entries.map(event_totals) ?? [],
  );
}

/** One event's contribution: its bytes and its captured file attachments. */
function event_totals(entry: CalendarEventEntry): ItemTotals {
  const attachments = entry.attachments ?? [];
  return {
    container_id: entry.calendar_id,
    size_bytes: entry.size_bytes,
    extra_count: attachments.length,
    extra_size_bytes: attachments.reduce((sum, a) => sum + a.size_bytes, 0),
  };
}
