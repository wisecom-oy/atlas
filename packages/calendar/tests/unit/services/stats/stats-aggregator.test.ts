import { describe, expect, it } from 'vitest';
import type { CalendarEventEntry, CalendarSnapshotManifest } from '@wisecom/atlas-types';
import type { FullSnapshotStatsInput } from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import {
  MAILBOX,
  SOURCE_CALENDARS,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { aggregate_calendar_stats } from '@/services/stats/stats-aggregator';

function event(
  event_id: string,
  calendar_id: string,
  size_bytes: number,
  attachment_sizes?: number[],
): CalendarEventEntry {
  return {
    event_id,
    calendar_id,
    event_type: 'singleInstance',
    storage_key: `calendar/data/${MAILBOX}/${event_id}`,
    checksum: event_id,
    size_bytes,
    ...(attachment_sizes === undefined
      ? {}
      : {
          attachments: attachment_sizes.map((size, index) => ({
            attachment_id: `${event_id}-att-${index}`,
            name: `file-${index}.pdf`,
            is_inline: false,
            storage_key: `calendar/attachments/${MAILBOX}/${event_id}-${index}`,
            checksum: `${event_id}-${index}`,
            size_bytes: size,
          })),
        }),
  };
}

function manifest(entries: CalendarEventEntry[]): CalendarSnapshotManifest {
  return {
    id: 'cal-snap-2-abc',
    tenant_id: 'tenant-1',
    mailbox_id: MAILBOX,
    snapshot_id: 'cal-snap-2-abc',
    created_at: '2026-05-02T00:00:00.000Z',
    total_events: entries.length,
    total_size_bytes: 0,
    calendars: SOURCE_CALENDARS,
    entries,
  };
}

function input(
  newest: CalendarSnapshotManifest | undefined,
): FullSnapshotStatsInput<CalendarSnapshotManifest> {
  return {
    history: {
      owner_id: MAILBOX,
      snapshot_count: 2,
      first_backup_at: '2026-04-01T00:00:00.000Z',
      latest_backup_at: '2026-05-02T00:00:00.000Z',
      latest_snapshot_id: 'cal-snap-2-abc',
    },
    months: [
      { month: '2026-04', snapshot_count: 1, item_count: 2, size_bytes: 300 },
      { month: '2026-05', snapshot_count: 1, item_count: 3, size_bytes: 650 },
    ],
    newest,
  };
}

describe('aggregate_calendar_stats', () => {
  it('totals the newest snapshot per calendar, attachments included', () => {
    const stats = aggregate_calendar_stats(
      input(
        manifest([
          event('e1', 'src-default', 100, [200, 50]),
          event('e2', 'src-default', 100),
          event('e3', 'src-work', 200, []),
        ]),
      ),
    );

    expect(stats).toMatchObject({
      owner_id: MAILBOX,
      snapshot_count: 2,
      latest_snapshot_id: 'cal-snap-2-abc',
      total_events: 3,
      total_size_bytes: 650,
      attachment_count: 2,
      attachment_size_bytes: 250,
    });
    expect(stats.calendars).toEqual([
      {
        calendar_id: 'src-default',
        calendar_name: 'Calendar',
        event_count: 2,
        total_size_bytes: 450,
        attachment_count: 2,
        attachment_size_bytes: 250,
      },
      {
        calendar_id: 'src-work',
        calendar_name: 'Work',
        event_count: 1,
        total_size_bytes: 200,
        attachment_count: 0,
        attachment_size_bytes: 0,
      },
    ]);
  });

  it('keeps an empty calendar and labels a calendar the list lacks with its ID', () => {
    const stats = aggregate_calendar_stats(input(manifest([event('e1', 'src-gone', 10)])));

    expect(stats.calendars.map((c) => [c.calendar_name, c.event_count])).toEqual([
      ['Calendar', 0],
      ['Work', 0],
      ['src-gone', 1],
    ]);
  });

  it('renames the month item count to event_count', () => {
    const stats = aggregate_calendar_stats(input(manifest([])));

    expect(stats.monthly_breakdown).toEqual([
      { month: '2026-04', snapshot_count: 1, event_count: 2, size_bytes: 300 },
      { month: '2026-05', snapshot_count: 1, event_count: 3, size_bytes: 650 },
    ]);
  });

  it('reports zero totals and no calendars for a mailbox never backed up', () => {
    const stats = aggregate_calendar_stats({
      history: { owner_id: MAILBOX, snapshot_count: 0 },
      months: [],
      newest: undefined,
    });

    expect(stats).toEqual({
      owner_id: MAILBOX,
      snapshot_count: 0,
      total_events: 0,
      total_size_bytes: 0,
      attachment_count: 0,
      attachment_size_bytes: 0,
      calendars: [],
      monthly_breakdown: [],
    });
  });
});
