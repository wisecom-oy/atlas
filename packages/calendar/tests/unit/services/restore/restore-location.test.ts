import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import 'reflect-metadata';

import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { describe, expect, it } from 'vitest';

import { CalendarRestoreService } from '@/services/restore/restore.service';

/** The first event id the fake connector issues, which is the restored series master. */
const SERIES_ID = 'evt-new-1';

const ORIGINAL_START = '2030-01-21T09:00:00Z';

/** What Graph beta returns as `location` for an event without one; its `locations` is empty. */
const NO_LOCATION_FROM_BETA = {
  displayName: '',
  locationType: 'default',
  uniqueIdType: 'unknown',
  address: { type: 'unknown' },
  coordinates: {},
};

/** The same location as v1.0 returns and accepts it. */
const NO_LOCATION = { ...NO_LOCATION_FROM_BETA, address: {} };

const V1_ADDRESS = {
  street: '1 Example Street',
  city: 'Helsinki',
  state: 'Uusimaa',
  countryOrRegion: 'Finland',
  postalCode: '00100',
};

/** A location with an address and coordinates, whose address also has the given fields. */
function office(address_fields: Record<string, unknown>): Record<string, unknown> {
  return {
    displayName: 'Head office',
    locationUri: '',
    locationType: 'default',
    uniqueId: 'Head office',
    uniqueIdType: 'private',
    address: { ...address_fields, ...V1_ADDRESS },
    coordinates: { latitude: 60.17, longitude: 24.94 },
  };
}

/** Restores one weekly series whose only occurrence is `inst-1`, and returns what was written. */
async function restore_series(fields: Record<string, unknown>) {
  const rig = calendar_rig(
    (s) =>
      new CalendarRestoreService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        stub_owner_leases().leases,
      ),
  );
  rig.script.instances[SERIES_ID] = [
    calendar_event('inst-1', { type: 'occurrence', originalStart: ORIGINAL_START }),
  ];
  const master = calendar_event('e-series', { type: 'seriesMaster', ...fields });
  save_snapshot(rig.manifests, [stored_event(rig.objects, 'src-default', master)]);
  await rig.service.restore_calendar(TENANT, MAILBOX, { snapshot_id: SNAPSHOT });
  return {
    created: rig.calls.created_events[0]?.payload,
    patch: rig.calls.patches.find(({ event_id }) => event_id === 'inst-1')?.patch,
  };
}

describe('restore event location', () => {
  it('creates a series without a location in the shape v1.0 accepts', async () => {
    const { created } = await restore_series({ location: NO_LOCATION_FROM_BETA, locations: [] });

    expect(created?.['location']).toEqual(NO_LOCATION);
    expect(created?.['locations']).toEqual([]);
  });

  it('clears the location of an exception that has none, on a series that has one', async () => {
    const { patch } = await restore_series({
      location: office({ type: 'unknown' }),
      locations: [office({ type: 'unknown' })],
      exceptionOccurrences: [
        { originalStart: ORIGINAL_START, location: NO_LOCATION_FROM_BETA, locations: [] },
      ],
    });

    expect(patch?.['location']).toEqual(NO_LOCATION);
    expect(patch?.['locations']).toEqual([]);
  });

  it.each([
    ['an unknown address type', { type: 'unknown' }],
    ['a business address type', { type: 'business' }],
    ['a P.O. box', { postOfficeBox: '42' }],
    ['an empty P.O. box', { postOfficeBox: null }],
  ])('keeps name, address and coordinates of a location with %s', async (_case, beta_fields) => {
    const stored = { location: office(beta_fields), locations: [office(beta_fields)] };

    const { created, patch } = await restore_series({
      ...stored,
      exceptionOccurrences: [{ originalStart: ORIGINAL_START, ...stored }],
    });

    expect(created?.['location']).toEqual(office({}));
    expect(created?.['locations']).toEqual([office({})]);
    expect(patch?.['locations']).toEqual([office({})]);
  });

  it('patches an occurrence with `locations` alone, so Exchange keeps the address', async () => {
    const stored = { location: office({}), locations: [office({})] };

    const { patch } = await restore_series({
      ...stored,
      exceptionOccurrences: [{ originalStart: ORIGINAL_START, ...stored }],
    });

    expect(patch).toBeDefined();
    expect(patch).not.toHaveProperty('location');
  });

  it('patches an occurrence with `location` when no `locations` are stored', async () => {
    const { patch } = await restore_series({
      exceptionOccurrences: [
        { originalStart: ORIGINAL_START, location: office({ type: 'unknown' }) },
      ],
    });

    expect(patch?.['location']).toEqual(office({}));
  });

  it('leaves a location without an address as it is stored', async () => {
    const room = { displayName: 'Room 4', locationType: 'default' };

    const { created } = await restore_series({ location: room, locations: [room] });

    expect(created?.['location']).toEqual(room);
    expect(created?.['locations']).toEqual([room]);
  });

  it('adds no location to an event stored without the fields', async () => {
    const { created, patch } = await restore_series({
      exceptionOccurrences: [{ originalStart: ORIGINAL_START, subject: 'Moved' }],
    });

    for (const written of [created, patch]) {
      expect(written).toBeDefined();
      expect(written).not.toHaveProperty('location');
      expect(written).not.toHaveProperty('locations');
    }
  });
});
