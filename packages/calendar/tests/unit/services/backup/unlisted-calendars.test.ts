import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { GraphUnavailableError, ListingIncompleteError } from '@wisecom/atlas-types';
import {
  calendar,
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { list_calendars } from '@/adapters/graph-calendar-calendars';
import { CalendarBackupService } from '@/services/backup/backup.service';

/**
 * Issue #1075: a calendar listing with no calendars, or without one previously backed-up
 * calendar, was taken as the whole mailbox. The next snapshot recorded every unlisted event as
 * removed and the run reported HEALTHY.
 */
function harness() {
  const rig = calendar_rig(
    (s) =>
      new CalendarBackupService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        s.cursors,
        stub_owner_leases().leases,
      ),
  );
  rig.script.deltas['cal-default'] = delta_of('default-1', [calendar_event('e-default')]);
  rig.script.deltas['cal-work'] = delta_of('work-1', [calendar_event('e-work')]);
  return rig;
}

/** A first run over the default and Work calendars, one event each; the second run reads no changes. */
async function backed_up_twice_ready() {
  const h = harness();
  await h.service.backup_calendar('tenant-1', MAILBOX);
  h.script.deltas['cal-default'] = delta_of('default-2');
  h.script.deltas['cal-work'] = delta_of('work-2');
  return h;
}

describe('calendar backup when the listing holds no calendars (#1075)', () => {
  it('fails with a listing error, writing neither snapshot nor cursor', async () => {
    const h = await backed_up_twice_ready();
    const [first_snapshot] = h.manifests.saved;
    const [first_cursor] = h.cursors.saved;
    const graph = stub_graph_client((call) =>
      call.url.includes('/calendars?') ? { value: [] } : { id: 'cal-default' },
    );
    h.connector.list_calendars = (ref) =>
      list_calendars(graph.client as unknown as Client, ref.mailbox_id);

    await expect(h.service.backup_calendar('tenant-1', MAILBOX)).rejects.toBeInstanceOf(
      ListingIncompleteError,
    );

    expect(h.manifests.saved).toEqual([first_snapshot]);
    expect(h.cursors.saved).toEqual([first_cursor]);
    expect(first_snapshot?.entries.map((e) => e.event_id).sort()).toEqual(['e-default', 'e-work']);
  });
});

describe('calendar backup when the listing leaves out a backed-up calendar (#1075)', () => {
  it('records its events as removed only after a direct read confirms it gone', async () => {
    const h = await backed_up_twice_ready();
    h.script.calendars = [calendar('cal-default', 'Calendar', { is_default: true })];

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(h.calls.found_calendars).toEqual(['cal-work']);
    expect(result.snapshot?.entries.map((e) => e.event_id)).toEqual(['e-default']);
    expect(result.summary).toMatchObject({ events_removed: 1, healthy: true, warnings: [] });
  });

  it('backs up a calendar the listing left out that still exists, and warns', async () => {
    const h = await backed_up_twice_ready();
    const [first_snapshot] = h.manifests.saved;
    h.script.unlisted_calendars = [calendar('cal-work', 'Work')];
    h.script.calendars = [calendar('cal-default', 'Calendar', { is_default: true })];

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(h.calls.found_calendars).toEqual(['cal-work']);
    expect(h.calls.delta.at(-1)).toEqual({ calendar_id: 'cal-work', delta_link: 'work-1' });
    expect(result.snapshot).toBeUndefined();
    expect(result.summary).toMatchObject({ events_removed: 0, healthy: true });
    expect(result.summary.warnings).toEqual([
      "Calendar Work was missing from Microsoft Graph's listing, but a direct read found it",
    ]);
    expect(h.cursors.saved.at(-1)?.delta_link_by_calendar).toEqual({
      'cal-default': 'default-2',
      'cal-work': 'work-2',
    });
    expect(first_snapshot?.entries).toHaveLength(2);
  });

  it('keeps its events and reports the run partial when the direct read fails', async () => {
    const h = await backed_up_twice_ready();
    h.script.calendars = [calendar('cal-default', 'Calendar', { is_default: true })];
    h.connector.find_calendar = async () => {
      throw new GraphUnavailableError('kept answering 400', { retries: 2, elapsed_ms: 6_000 });
    };

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(result.snapshot).toBeUndefined();
    expect(h.manifests.saved.at(-1)?.calendars.map((c) => c.calendar_id)).toEqual([
      'cal-default',
      'cal-work',
    ]);
    expect(result.summary).toMatchObject({ events_removed: 0, healthy: false });
    expect(result.summary.errors).toEqual([
      "Calendar cal-work was missing from Microsoft Graph's listing and a direct read failed, " +
        'so its previous events were kept: kept answering 400',
    ]);
  });

  it('keeps the events on every run while the read keeps failing, then removes them once it is gone', async () => {
    const h = await backed_up_twice_ready();
    h.script.calendars = [calendar('cal-default', 'Calendar', { is_default: true })];
    const real_find = h.connector.find_calendar;
    h.connector.find_calendar = async () => {
      throw new GraphUnavailableError('kept answering 400', { retries: 2, elapsed_ms: 6_000 });
    };
    h.script.deltas['cal-default'] = delta_of('default-3', [calendar_event('e-default-2')]);

    const kept = await h.service.backup_calendar('tenant-1', MAILBOX);
    h.connector.find_calendar = real_find;
    h.script.deltas['cal-default'] = delta_of('default-4');
    const confirmed = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(kept.snapshot?.entries.map((e) => e.event_id).sort()).toEqual([
      'e-default',
      'e-default-2',
      'e-work',
    ]);
    expect(kept.snapshot?.calendars.map((c) => c.calendar_id)).toEqual(['cal-default', 'cal-work']);
    expect(kept.summary.healthy).toBe(false);
    expect(confirmed.snapshot?.entries.map((e) => e.event_id).sort()).toEqual([
      'e-default',
      'e-default-2',
    ]);
    expect(confirmed.summary).toMatchObject({ events_removed: 1, healthy: true });
  });

  it('reads no calendar directly while the listing holds every backed-up calendar', async () => {
    const h = await backed_up_twice_ready();

    await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(h.calls.found_calendars).toEqual([]);
  });
});

describe('calendar backup of a mailbox whose default calendar is empty (#1075)', () => {
  it('backs up normally, reading no calendar directly', async () => {
    const h = harness();
    h.script.deltas['cal-default'] = delta_of('default-1');

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-work-2')]);
    const second = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(result.snapshot?.calendars.map((c) => c.calendar_id)).toEqual([
      'cal-default',
      'cal-work',
    ]);
    expect(result.snapshot?.entries.map((e) => e.event_id)).toEqual(['e-work']);
    expect(second.snapshot?.entries.map((e) => e.event_id).sort()).toEqual(['e-work', 'e-work-2']);
    expect(second.summary).toMatchObject({ events_removed: 0, healthy: true, warnings: [] });
    expect(h.calls.found_calendars).toEqual([]);
  });
});
