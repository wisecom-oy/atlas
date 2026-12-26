import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import {
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { CalendarBackupService } from '@/services/backup/backup.service';
import { summarise_recurrence } from '@/services/backup/event-schedule-fields';

/** Backup service over in-memory stores. */
function backup_harness() {
  return calendar_rig(
    (s) =>
      new CalendarBackupService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        s.cursors,
        stub_owner_leases().leases,
      ),
  );
}

/** Graph's `recurrence` as `events/delta` returns it, placeholders included. */
function graph_recurrence(range: Readonly<Record<string, unknown>>) {
  return {
    pattern: { type: 'weekly', interval: 2, month: 0, dayOfMonth: 0, daysOfWeek: ['monday'] },
    range: {
      startDate: '2026-12-07',
      endDate: '0001-01-01',
      recurrenceTimeZone: 'FLE Standard Time',
      numberOfOccurrences: 0,
      ...range,
    },
  };
}

/** Backs up one delta item and returns its manifest entry. */
async function entry_for(delta_item: Readonly<Record<string, unknown>>, master = delta_item) {
  const h = backup_harness();
  h.script.deltas['cal-work'] = delta_of('work-1', [calendar_event('e-1', delta_item)]);
  h.script.series_masters['e-1'] = calendar_event('e-1', master);
  const result = await h.service.backup_calendar('tenant-1', MAILBOX);
  return result.snapshot?.entries.find((e) => e.event_id === 'e-1');
}

describe('calendar entry schedule fields', () => {
  it('records a single instance end and all-day flag from the delta item, in UTC', async () => {
    const entry = await entry_for({
      start: { dateTime: '2026-12-10T08:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-12-10T08:30:00.0000000', timeZone: 'UTC' },
      isAllDay: false,
    });

    expect(entry).toMatchObject({
      start_at: '2026-12-10T08:00:00.0000000',
      end_at: '2026-12-10T08:30:00.0000000',
      is_all_day: false,
    });
    expect(entry?.recurrence).toBeUndefined();
  });

  it('marks an all-day event with its floating midnight dates', async () => {
    const entry = await entry_for({
      start: { dateTime: '2026-12-11T00:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-12-12T00:00:00.0000000', timeZone: 'UTC' },
      isAllDay: true,
    });

    expect(entry).toMatchObject({
      start_at: '2026-12-11T00:00:00.0000000',
      end_at: '2026-12-12T00:00:00.0000000',
      is_all_day: true,
    });
  });

  it('takes a series master start and end from the UTC delta item, not the zoned master', async () => {
    const entry = await entry_for(
      {
        type: 'seriesMaster',
        start: { dateTime: '2026-12-07T07:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2026-12-07T07:15:00.0000000', timeZone: 'UTC' },
        recurrence: graph_recurrence({ type: 'endDate', endDate: '2027-03-29' }),
      },
      {
        type: 'seriesMaster',
        start: { dateTime: '2026-12-07T09:00:00.0000000', timeZone: 'FLE Standard Time' },
        end: { dateTime: '2026-12-07T09:15:00.0000000', timeZone: 'FLE Standard Time' },
      },
    );

    expect(entry).toMatchObject({
      event_type: 'seriesMaster',
      start_at: '2026-12-07T07:00:00.0000000',
      end_at: '2026-12-07T07:15:00.0000000',
      recurrence: {
        pattern_type: 'weekly',
        interval: 2,
        range_type: 'endDate',
        start_date: '2026-12-07',
        end_date: '2027-03-29',
        time_zone: 'FLE Standard Time',
      },
    });
    expect(entry?.recurrence?.number_of_occurrences).toBeUndefined();
  });

  it('leaves the end fields out of an entry whose delta item has none', async () => {
    const entry = await entry_for({ start: undefined, end: undefined });

    expect(entry?.start_at).toBeUndefined();
    expect(entry?.end_at).toBeUndefined();
    expect(entry?.is_all_day).toBeUndefined();
  });
});

describe('calendar entries written before the schedule fields', () => {
  /** A first backup whose manifest is then rewritten the way 7.4.0 wrote it, without the fields. */
  async function harness_with_old_manifest() {
    const h = backup_harness();
    h.script.deltas['cal-work'] = delta_of('work-1', [calendar_event('e-1', { isAllDay: false })]);
    await h.service.backup_calendar('tenant-1', MAILBOX);
    const first = h.manifests.saved[0];
    h.manifests.saved[0] = {
      ...first,
      entries: first.entries.map(
        ({
          event_id,
          calendar_id,
          event_type,
          subject,
          start_at,
          storage_key,
          checksum,
          size_bytes,
        }) => ({
          event_id,
          calendar_id,
          event_type,
          subject,
          start_at,
          storage_key,
          checksum,
          size_bytes,
        }),
      ),
    };
    return h;
  }

  it('carries an unchanged event forward as it was recorded, without the new fields', async () => {
    const h = await harness_with_old_manifest();
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-new')]);

    const second = await h.service.backup_calendar('tenant-1', MAILBOX);

    const carried = second.snapshot?.entries.find((e) => e.event_id === 'e-1');
    expect(carried?.start_at).toBe('2030-01-01T09:00:00.0000000');
    expect(carried?.end_at).toBeUndefined();
    expect(carried?.is_all_day).toBeUndefined();
  });

  it('writes a snapshot recording the new fields on a full backup, without counting a change', async () => {
    const h = await harness_with_old_manifest();
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-1', { isAllDay: false })]);

    const second = await h.service.backup_calendar('tenant-1', MAILBOX, { force_full: true });

    const refreshed = second.snapshot?.entries.find((e) => e.event_id === 'e-1');
    expect(refreshed).toMatchObject({ end_at: '2030-01-01T10:00:00.0000000', is_all_day: false });
    expect(second.summary.events_changed).toBe(0);
  });

  it('writes no snapshot when a full read the cursor forced records the same fields again', async () => {
    const h = backup_harness();
    h.script.deltas['cal-work'] = delta_of('work-1', [calendar_event('e-1', { isAllDay: false })]);
    await h.service.backup_calendar('tenant-1', MAILBOX);
    // Without a cursor the run reads in full on its own. An operator's full run always writes one.
    h.cursors.saved.length = 0;

    const second = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(h.calls.delta.at(-1)?.delta_link).toBeUndefined();
    expect(second.summary.snapshot_created).toBe(false);
  });
});

describe('summarise_recurrence', () => {
  it('says a series with no end date is noEnd and drops the placeholder end date and count', () => {
    expect(summarise_recurrence(graph_recurrence({ type: 'noEnd' }))).toEqual({
      pattern_type: 'weekly',
      interval: 2,
      range_type: 'noEnd',
      start_date: '2026-12-07',
      end_date: undefined,
      number_of_occurrences: undefined,
      time_zone: 'FLE Standard Time',
    });
  });

  it('keeps the occurrence count of a numbered series and drops the placeholder end date', () => {
    const summary = summarise_recurrence(
      graph_recurrence({ type: 'numbered', numberOfOccurrences: 5 }),
    );

    expect(summary).toMatchObject({ range_type: 'numbered', number_of_occurrences: 5 });
    expect(summary?.end_date).toBeUndefined();
  });

  it.each([
    ['no recurrence', null],
    ['no pattern', { range: { type: 'noEnd', startDate: '2026-12-07' } }],
    ['no range', { pattern: { type: 'daily', interval: 1 } }],
    ['no start date', graph_recurrence({ type: 'noEnd', startDate: undefined })],
    [
      'a zero interval',
      { ...graph_recurrence({ type: 'noEnd' }), pattern: { type: 'daily', interval: 0 } },
    ],
  ])('records nothing for %s', (_label, recurrence) => {
    expect(summarise_recurrence(recurrence)).toBeUndefined();
  });
});
