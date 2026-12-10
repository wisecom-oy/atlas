/**
 * Issue #1075. A calendar listing is the backup's only source of the calendar set, so a `200` that
 * held no calendars was taken as an empty mailbox and the next snapshot dropped every event. A
 * mailbox always has a default calendar, the way Contacts always has its default folder, so a
 * listing without it is refused.
 */

import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { ListingIncompleteError } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';

import { list_calendars } from '@/adapters/graph-calendar-calendars';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const CALENDARS = `/users/${MAILBOX}/calendars?$select=id,name,isDefaultCalendar,canEdit&$count=true`;
const DEFAULT_CALENDAR = `/users/${MAILBOX}/calendar?$select=id`;

/** Answers the listing with `listing` and the direct read of the default calendar with `cal-default`. */
function client_for(listing: unknown) {
  const graph = stub_graph_client((call: GraphCall) =>
    call.url === DEFAULT_CALENDAR ? { id: 'cal-default' } : listing,
  );
  const urls = (): string[] => graph.calls.map((call) => call.url);
  return { client: graph.client as unknown as Client, urls };
}

describe('list_calendars anchors the default calendar (#1075)', () => {
  it('sends no extra request when Graph flags the default calendar', async () => {
    const { client, urls } = client_for({
      value: [
        { id: 'cal-work', name: 'Work', canEdit: true },
        { id: 'cal-default', name: 'Calendar', isDefaultCalendar: true, canEdit: true },
      ],
      '@odata.count': 2,
    });

    const calendars = await list_calendars(client, MAILBOX);

    expect(calendars.map((c) => c.id)).toEqual(['cal-default', 'cal-work']);
    expect(urls()).toEqual([CALENDARS]);
  });

  it('reads the default calendar directly when no listed calendar carries the flag', async () => {
    const { client, urls } = client_for({
      value: [
        { id: 'cal-work', name: 'Work', canEdit: true },
        { id: 'cal-default', name: 'Calendar', canEdit: true },
      ],
      '@odata.count': 2,
    });

    const calendars = await list_calendars(client, MAILBOX);

    expect(calendars.map((c) => [c.id, c.is_default])).toEqual([
      ['cal-default', true],
      ['cal-work', false],
    ]);
    expect(urls()).toEqual([CALENDARS, DEFAULT_CALENDAR]);
  });

  it.each([
    ['a count of 0', { value: [], '@odata.count': 0 }],
    ['no count', { value: [] }],
  ])('refuses an empty listing with %s, since the default calendar exists', async (_l, body) => {
    const { client } = client_for(body);

    const listing = list_calendars(client, MAILBOX);

    await expect(listing).rejects.toBeInstanceOf(ListingIncompleteError);
    await expect(listing).rejects.toMatchObject({
      code: 'ATLAS_LISTING_INCOMPLETE',
      listing: 'calendars',
      listed_count: 0,
      missing: "the mailbox's default calendar",
    });
    await expect(listing).rejects.toThrow(
      "Microsoft Graph listed 0 calendars without the mailbox's default calendar",
    );
  });

  it('refuses a listing that holds other calendars but not the default one', async () => {
    const { client } = client_for({
      value: [{ id: 'cal-work', name: 'Work', canEdit: true }],
      '@odata.count': 1,
    });

    await expect(list_calendars(client, MAILBOX)).rejects.toMatchObject({
      listed_count: 1,
      missing: "the mailbox's default calendar",
    });
  });
});
