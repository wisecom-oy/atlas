/**
 * Issue #1011: a selected-event restore keeps every safety property of a full restore. A series
 * master brings its exceptions and cancellations, an incomplete earlier copy is replaced, no one is
 * invited, and cancellation, permission refusal and listing failures behave as they do in full.
 */
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import 'reflect-metadata';

import {
  AuthError,
  GraphUnavailableError,
  MissingGraphPermissionsError,
} from '@wisecom/atlas-types';
import type { GraphEventPayload } from '@wisecom/atlas-types';
import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  PENDING_TAG_ID,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { describe, expect, it } from 'vitest';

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

/** A weekly series master with one moved occurrence and one cancelled occurrence. */
const SERIES = calendar_event('e-series', {
  type: 'seriesMaster',
  subject: 'Standup',
  start: { dateTime: '2030-01-20T09:00:00', timeZone: 'Europe/Berlin' },
  attendees: [{ emailAddress: { address: 'attendee@example.com' }, type: 'required' }],
  exceptionOccurrences: [
    { originalStart: '2030-01-20T09:00:00Z', subject: 'Standup moved', type: 'exception' },
  ],
  cancelledOccurrences: ['OID.AAMk-series.2030-01-22'],
});

/** A restored occurrence of the series, as `list_series_instances` returns it. */
function occurrence(id: string, original: string, day: string): GraphEventPayload {
  return calendar_event(id, {
    type: 'occurrence',
    originalStart: original,
    start: { dateTime: `${day}T10:00:00.0000000`, timeZone: 'Europe/Berlin' },
  });
}

/** A snapshot of one series and three single events, two of them in the default calendar. */
function seed_snapshot(rig: Rig): void {
  save_snapshot(rig.manifests, [
    stored_event(rig.objects, 'src-default', calendar_event('e-1')),
    stored_event(rig.objects, 'src-default', SERIES),
    stored_event(rig.objects, 'src-default', calendar_event('e-2')),
    stored_event(rig.objects, 'src-work', calendar_event('w-1')),
  ]);
}

function restore(rig: Rig, event_ids: string[], signal?: AbortSignal) {
  return rig.service.restore_calendar(TENANT, MAILBOX, {
    snapshot_id: SNAPSHOT,
    event_ids,
    ...(signal ? { abort_signal: signal } : {}),
  });
}

function missing_grant(permission: string): MissingGraphPermissionsError {
  return new MissingGraphPermissionsError('403', {
    permissions: [permission],
    status_code: 403,
    graph_code: 'ErrorAccessDenied',
  });
}

describe('selected-event restore safety (issue #1011)', () => {
  it('restores a series master with its exceptions and cancelled occurrences', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    // The first event id the fake connector issues is the restored series master.
    rig.script.instances['evt-new-1'] = [
      occurrence('inst-1', '2030-01-20T09:00:00Z', '2030-01-20'),
      occurrence('inst-3', '2030-01-22T09:00:00Z', '2030-01-22'),
    ];

    const result = await restore(rig, ['e-series']);

    expect(result.errors).toEqual([]);
    expect(result.events_restored).toBe(1);
    expect(rig.calls.created_events.map((c) => c.payload['subject'])).toEqual(['Standup']);
    expect(rig.calls.patches.map((p) => p.event_id)).toContain('inst-1');
    expect(rig.calls.deleted_occurrences).toEqual(['inst-3']);
  });

  it('never sends attendees, so no one is invited', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);

    await restore(rig, ['e-series']);

    expect(rig.calls.created_events[0]?.payload['attendees']).toBeUndefined();
  });

  it('replaces a selected event an earlier run left incomplete', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.target_events['cal-default'] = [
      calendar_event('t-pending', {
        iCalUId: 'target-uid',
        singleValueExtendedProperties: [{ id: PENDING_TAG_ID, value: 'e-1' }],
      }),
    ];

    const result = await restore(rig, ['e-1']);

    expect(result.events_restored).toBe(1);
    expect(rig.calls.deleted_events).toEqual(['t-pending']);
    expect(rig.calls.created_events).toHaveLength(1);
  });

  it('stops before the next selected event once the caller aborts', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    const controller = new AbortController();
    rig.script.hooks = {
      create_event: () => {
        controller.abort();
        return undefined;
      },
    };

    const result = await restore(rig, ['e-1', 'e-2'], controller.signal);

    expect(result.interrupted).toBe(true);
    expect(result.events_restored).toBe(1);
    expect(rig.calls.created_events).toHaveLength(1);
  });

  it('ends the run on an AuthError, as a full restore does', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.hooks = { create_event: () => new AuthError('Calendars.ReadWrite is not granted') };

    await expect(restore(rig, ['e-1', 'e-2'])).rejects.toBeInstanceOf(AuthError);
    expect(rig.calls.created_events).toEqual([]);
  });

  it('records a refused selected event and continues with the next', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.hooks = {
      create_event: (payload) =>
        payload['subject'] === 'Event e-1' ? new Error('403 ErrorAccessDenied') : undefined,
    };

    const result = await restore(rig, ['e-1', 'e-2']);

    expect(result.errors).toEqual([
      'Event "Event e-1" (e-1) failed to restore: 403 ErrorAccessDenied',
    ]);
    expect(result.events_restored).toBe(1);
  });

  it('fails the selected events of a calendar whose listing failed, never treating it as empty', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.hooks = {
      list_events: () =>
        new GraphUnavailableError(
          'Microsoft Graph kept failing after 12 retries: 503 ServiceUnavailable',
          { retries: 12, elapsed_ms: 1_411_000 },
          { status_code: 503 },
        ),
    };

    const result = await restore(rig, ['e-1', 'e-2']);

    expect(rig.calls.listed_events).toEqual(['cal-default']);
    expect(rig.calls.created_events).toEqual([]);
    expect(result.events_skipped).toBe(0);
    expect(result.errors).toHaveLength(2);
  });

  it('names an event refused as a missing grant and restores the next (issue #1161)', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.hooks = {
      create_event: (payload) =>
        payload['subject'] === 'Event e-1' ? missing_grant('Calendars.ReadWrite') : undefined,
    };

    const result = await restore(rig, ['e-1', 'e-2']);

    expect(result.events_restored).toBe(1);
    expect(result.errors).toEqual([
      expect.stringContaining('Microsoft Graph refused this write with 403 ErrorAccessDenied'),
    ]);
  });

  it('keeps a series whose changes were refused, and names them (issue #1161)', async () => {
    const rig = restore_harness();
    seed_snapshot(rig);
    rig.script.instances['evt-new-1'] = [
      occurrence('inst-1', '2030-01-20T09:00:00Z', '2030-01-20'),
      occurrence('inst-3', '2030-01-22T09:00:00Z', '2030-01-22'),
    ];
    rig.script.hooks = { delete_occurrence: () => missing_grant('Calendars.ReadWrite') };

    const result = await restore(rig, ['e-series']);

    expect(result.events_restored).toBe(1);
    expect(result.errors).toEqual([
      expect.stringMatching(/restored, but .*Microsoft Graph refused this write with 403/),
    ]);
  });
});
