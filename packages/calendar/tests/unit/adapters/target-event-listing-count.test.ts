import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { ListingIncompleteError } from '@wisecom/atlas-types';
import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import {
  graph_error,
  stub_graph_client,
  type GraphRoute,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { list_calendar_events } from '@/adapters/graph-calendar-events';
import { CalendarRestoreService } from '@/services/restore/restore.service';

const ids = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `e${i}` }));
const is_class_count = (url: string): boolean => decodeURIComponent(url).includes('0x001A');

function list_through(route: GraphRoute) {
  const graph = stub_graph_client(route);
  const client = graph.client as unknown as Client;
  return { calls: graph.calls, listing: () => list_calendar_events(client, MAILBOX, 'cal-work') };
}

// Issue #1142: restore creates every event this listing does not hold, so a short one duplicates.
describe('the listing of a target calendar', () => {
  it('asks for the count and accepts a listing that reaches it in one request', async () => {
    const { calls, listing } = list_through(() => ({ value: ids(2), '@odata.count': 2 }));

    await expect(listing()).resolves.toHaveLength(2);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('$count=true');
  });

  it('refuses a listing that ends before the count', async () => {
    const { listing } = list_through((call) =>
      is_class_count(call.url)
        ? { value: ids(1), '@odata.count': 150 }
        : { value: ids(100), '@odata.count': 150 },
    );

    const failure = await listing().catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(ListingIncompleteError);
    expect(failure).toMatchObject({ listed_count: 100, reported_count: 150 });
  });

  it('accepts a listing short only by items that are not events', async () => {
    const { calls, listing } = list_through((call) =>
      is_class_count(call.url)
        ? { value: ids(1), '@odata.count': 2 }
        : { value: ids(2), '@odata.count': 3 },
    );

    await expect(listing()).resolves.toHaveLength(2);

    expect(decodeURIComponent(calls[1]?.url ?? '')).toContain(
      "ep/id eq 'String 0x001A' and startswith(ep/value,'IPM.Appointment')",
    );
  });

  it('fails when the count of events cannot be read', async () => {
    const { listing } = list_through((call) => {
      if (is_class_count(call.url)) throw graph_error(400, 'ErrorInvalidRequest');
      return { value: ids(2), '@odata.count': 3 };
    });

    await expect(listing()).rejects.toThrow('ErrorInvalidRequest');
  });

  it('stops a restore before it creates anything in that calendar', async () => {
    const rig = calendar_rig(
      (s) =>
        new CalendarRestoreService(
          s.tenant_factory,
          s.connector,
          s.manifests,
          stub_owner_leases().leases,
        ),
    );
    save_snapshot(rig.manifests, [stored_event(rig.objects, 'src-work', calendar_event('w-1'))]);
    const { listing } = list_through(() => ({ value: ids(100), '@odata.count': 150 }));
    rig.connector.list_calendar_events = listing;

    const result = await rig.service.restore_calendar(TENANT, MAILBOX, { snapshot_id: SNAPSHOT });

    expect(rig.calls.created_events).toEqual([]);
    expect(result.events_restored).toBe(0);
    expect(result.errors).toEqual([
      expect.stringContaining('listed 100 of 150 events in the target calendar'),
    ]);
  });
});
