/**
 * Issue #1011: `event_ids` restores the listed events of a snapshot instead of the whole snapshot,
 * and maps or creates only the calendars that hold one of them.
 */
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import 'reflect-metadata';

import { NotFoundError } from '@wisecom/atlas-types';
import type { CalendarRecord } from '@wisecom/atlas-types';
import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  SNAPSHOT,
  SOURCE_CALENDARS,
  TENANT,
  save_snapshot,
  stored_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { describe, expect, it, vi } from 'vitest';

import { CalendarRestoreService } from '@/services/restore/restore.service';

/** Restore service over fresh in-memory stores. */
function restore_harness() {
  return calendar_rig(
    (s) =>
      new CalendarRestoreService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        stub_owner_leases().leases,
      ),
  );
}

type Rig = ReturnType<typeof restore_harness>;

/** Snapshot calendars: the two the target holds, plus `Projects` and `Holidays` it does not. */
const CALENDARS: CalendarRecord[] = [
  ...SOURCE_CALENDARS,
  { calendar_id: 'src-proj', display_name: 'Projects', is_default: false },
  { calendar_id: 'src-hol', display_name: 'Holidays', is_default: false },
];

/** Five events over four calendars; `Holidays` holds only `h-1`. */
function seed_snapshot(rig: Rig): void {
  save_snapshot(
    rig.manifests,
    [
      stored_event(rig.objects, 'src-default', calendar_event('e-1')),
      stored_event(rig.objects, 'src-default', calendar_event('e-2')),
      stored_event(rig.objects, 'src-work', calendar_event('w-1')),
      stored_event(rig.objects, 'src-proj', calendar_event('p-1')),
      stored_event(rig.objects, 'src-hol', calendar_event('h-1')),
    ],
    CALENDARS,
  );
}

function restore(rig: Rig, event_ids?: string[]) {
  return rig.service.restore_calendar(TENANT, MAILBOX, {
    snapshot_id: SNAPSHOT,
    ...(event_ids ? { event_ids } : {}),
  });
}

describe('calendar restore of selected events (issue #1011)', () => {
  it('creates exactly the selected event and no other', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    const result = await restore(rig, ['e-2']);

    expect(rig.calls.created_events.map((c) => c.payload['subject'])).toEqual(['Event e-2']);
    expect(result.events_restored + result.events_skipped).toBe(1);
    expect(result.unmatched_event_ids).toBeUndefined();
    expect(result.errors).toEqual([]);
    expect(rig.calls.listed_events).toEqual(['cal-default']);
  });

  it('skips a selected event the target already holds and writes nothing', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.target_events['cal-default'] = [calendar_event('t-1', { iCalUId: 'uid-e-2' })];

    const result = await restore(rig, ['e-2']);

    expect(result.events_skipped).toBe(1);
    expect(result.events_restored).toBe(0);
    expect(rig.calls.created_events).toEqual([]);
    expect(rig.calls.created_calendars).toEqual([]);
    expect(rig.calls.patches).toEqual([]);
    expect(rig.calls.deleted_events).toEqual([]);
  });

  it('creates only the calendars that hold a selected event', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    const result = await restore(rig, ['p-1', 'e-1']);

    expect(rig.calls.created_calendars).toEqual(['Projects']);
    expect(result.calendars_created).toBe(1);
    expect(result.events_restored).toBe(2);
  });

  it('restores the events in snapshot order, whatever order the IDs are given in', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    await restore(rig, ['w-1', 'e-1']);

    expect(rig.calls.created_events.map((c) => c.payload['subject'])).toEqual([
      'Event e-1',
      'Event w-1',
    ]);
  });

  it('restores an event listed twice once', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    const result = await restore(rig, ['e-1', 'e-1']);

    expect(result.events_restored).toBe(1);
    expect(rig.calls.created_events).toHaveLength(1);
  });

  it('restores the matched IDs and reports the others as unmatched', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    const result = await restore(rig, ['e-1', 'missing-1', 'missing-1']);

    expect(result.events_restored).toBe(1);
    expect(result.unmatched_event_ids).toEqual(['missing-1']);
    expect(result.errors).toEqual([]);
  });

  it('rejects before any Graph request when no ID matches', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    const list_calendars = vi.spyOn(rig.connector, 'list_calendars');

    await expect(restore(rig, ['missing-1', 'missing-2'])).rejects.toThrow(
      new NotFoundError('No event in the snapshot matches "missing-1", "missing-2"'),
    );
    expect(list_calendars).not.toHaveBeenCalled();
    expect(rig.calls.listed_events).toEqual([]);
    expect(rig.calls.created_calendars).toEqual([]);
    expect(rig.calls.created_events).toEqual([]);
  });

  it('rejects an empty list instead of restoring the whole snapshot', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    const list_calendars = vi.spyOn(rig.connector, 'list_calendars');

    await expect(restore(rig, [])).rejects.toBeInstanceOf(NotFoundError);
    expect(list_calendars).not.toHaveBeenCalled();
    expect(rig.calls.created_events).toEqual([]);
  });

  it('matches IDs exactly, as Graph IDs are case-sensitive', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    await expect(restore(rig, ['E-1'])).rejects.toBeInstanceOf(NotFoundError);
  });

  it('restores the whole snapshot and creates every missing calendar when no IDs are given', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    const result = await restore(rig);

    expect(result.events_restored).toBe(5);
    expect(rig.calls.created_calendars).toEqual(['Projects', 'Holidays']);
    expect(result.calendars_created).toBe(2);
    expect(result.unmatched_event_ids).toBeUndefined();
  });

  it('reports progress against the selected events, not the whole snapshot', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    const on_progress = vi.fn();

    await rig.service.restore_calendar(TENANT, MAILBOX, {
      snapshot_id: SNAPSHOT,
      event_ids: ['e-1', 'w-1'],
      on_progress,
    });

    const totals = on_progress.mock.calls.map(([event]) => (event as { total?: number }).total);
    expect(totals.filter((total) => total !== undefined)).not.toContain(5);
    expect(totals).toContain(2);
  });
});
