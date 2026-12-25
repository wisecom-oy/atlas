import 'reflect-metadata';

import type { GraphEventPayload } from '@wisecom/atlas-types';
import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { describe, expect, it } from 'vitest';

import { CalendarRestoreService } from '@/services/restore/restore.service';

/** The first event id the fake connector issues, which is the restored series master. */
const SERIES_ID = 'evt-new-1';
const DAYS = [1, 2, 3, 4, 5, 6, 7];

const date_of = (day: number): string => `2031-06-0${day}`;
const at_nine = (day: number) => ({ dateTime: `${date_of(day)}T09:00:00`, timeZone: 'UTC' });
const day_in = (value: unknown): number =>
  Number((value as { dateTime: string }).dateTime.slice(8, 10));

/** The stored exception of the meeting that `from` held, moved to `to`. */
const moved = (from: number, to: number) => ({
  originalStart: `${date_of(from)}T09:00:00Z`,
  subject: `Moved ${from}`,
  start: at_nine(to),
});

/**
 * A restore of a daily series over `DAYS` into a target that enforces Exchange's rule, as seen on
 * a real mailbox: a meeting cannot reach the day another meeting of the series is on, or pass it.
 * A cancelled meeting no longer counts.
 */
function series_restore() {
  const day_by_id = new Map(DAYS.map((day) => [`occ-${day}`, day]));
  const attempts: string[] = [];
  const rig = calendar_rig(
    (s) =>
      new CalendarRestoreService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        stub_owner_leases().leases,
      ),
  );
  const refusal_of_move = (id: string, to: number): Error | undefined => {
    attempts.push(`${id}>${to}`);
    const own = Number(id.slice(4));
    const crosses = [...day_by_id].some(([other, day]) => {
      if (other === id) return false;
      return Number(other.slice(4)) > own ? day <= to : day >= to;
    });
    if (crosses) {
      return graph_error(
        400,
        'ErrorOccurrenceCrossingBoundary',
        'Modified occurrence is crossing or overlapping adjacent occurrence.',
      );
    }
    day_by_id.set(id, to);
    return undefined;
  };
  rig.script.instances[SERIES_ID] = DAYS.map((day) =>
    calendar_event(`occ-${day}`, {
      type: 'occurrence',
      originalStart: `${date_of(day)}T09:00:00Z`,
      start: at_nine(day),
    }),
  );
  rig.script.hooks = {
    update_event: (id, patch) =>
      id === SERIES_ID ? undefined : refusal_of_move(id, day_in(patch['start'])),
    delete_occurrence: (id) => {
      day_by_id.delete(id);
      return undefined;
    },
  };
  const restore = (exceptions: unknown[], cancelled: number[] = []) => {
    const master: GraphEventPayload = calendar_event('e-series', {
      type: 'seriesMaster',
      subject: 'Standup',
      start: at_nine(1),
      exceptionOccurrences: exceptions,
      cancelledOccurrences: cancelled.map((day) => `OID.series.${date_of(day)}`),
    });
    save_snapshot(rig.manifests, [stored_event(rig.objects, 'src-default', master)]);
    return rig.service.restore_calendar(TENANT, MAILBOX, { snapshot_id: SNAPSHOT });
  };
  return { rig, day_by_id, attempts, restore };
}

// Issue #1170: moves ran before cancellations and once each, in stored order.
describe('restore of a series with moved meetings', () => {
  it('moves a meeting onto the day of a cancelled one', async () => {
    const h = series_restore();

    const result = await h.restore([moved(3, 4)], [4]);

    expect(result.errors).toEqual([]);
    expect(h.day_by_id.get('occ-3')).toBe(4);
    expect(h.day_by_id.has('occ-4')).toBe(false);
    expect(h.attempts).toEqual(['occ-3>4']);
  });

  it.each([
    ['one day later, earliest first', [moved(3, 4), moved(4, 5), moved(5, 6)], [6]],
    ['one day later, latest first', [moved(5, 6), moved(4, 5), moved(3, 4)], [6]],
    ['one day earlier, earliest first', [moved(3, 2), moved(4, 3), moved(5, 4)], [2]],
    ['one day earlier, latest first', [moved(5, 4), moved(4, 3), moved(3, 2)], [2]],
    ['both ways', [moved(2, 1), moved(3, 2), moved(5, 6), moved(6, 7)], [1, 7]],
  ])('restores a chain of meetings each moved %s', async (_, exceptions, cancelled) => {
    const h = series_restore();

    const result = await h.restore(exceptions, cancelled);

    expect(result.errors).toEqual([]);
    const placed = exceptions.map((exception) => day_in(exception.start));
    const originals = exceptions.map((e) => h.day_by_id.get(`occ-${Number(e.subject.slice(6))}`));
    expect(originals).toEqual(placed);
    expect(h.attempts.length).toBeLessThanOrEqual(2 * exceptions.length);
  });

  it('reports a move that stays refused once, and still applies the others', async () => {
    const h = series_restore();

    const result = await h.restore([moved(2, 3), moved(5, 6)], [6]);

    expect(result.errors).toEqual([
      'Event "Standup" (e-series) restored, but exception 2031-06-02T09:00:00Z not applied: ' +
        'Modified occurrence is crossing or overlapping adjacent occurrence.',
    ]);
    expect(h.day_by_id.get('occ-5')).toBe(6);
    expect(h.attempts.filter((attempt) => attempt === 'occ-2>3')).toHaveLength(2);
  });

  it('does not try a move again that failed for another reason', async () => {
    const h = series_restore();
    h.rig.script.hooks = {
      update_event: (id) => {
        h.attempts.push(id);
        return id === 'occ-3' ? graph_error(400, 'ErrorInvalidRequest') : undefined;
      },
    };

    const result = await h.restore([moved(3, 4), moved(5, 6)]);

    expect(result.errors).toHaveLength(1);
    expect(h.attempts.filter((id) => id === 'occ-3')).toHaveLength(1);
  });
});
