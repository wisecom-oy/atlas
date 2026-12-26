/**
 * Issue #1075. A calendar the previous snapshot holds that the listing leaves out is read directly
 * before its events are recorded as removed. Only a 404 that persists through every read of the
 * in-run confirmation rule (#864) counts as gone.
 */

import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError } from '@wisecom/atlas-types';
import {
  graph_error,
  stub_graph_client,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';

import { find_calendar } from '@/adapters/graph-calendar-calendars';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const WORK = `/users/${MAILBOX}/calendars/cal-work?$select=id,name,isDefaultCalendar,canEdit`;

/** A stub client that answers its nth call through `route`. */
function client_for(route: (count: number) => unknown) {
  let count = 0;
  const graph = stub_graph_client(() => route(++count));
  const urls = (): string[] => graph.calls.map((call) => call.url);
  return { client: graph.client as unknown as Client, urls };
}

/** Reads `cal-work`, advancing fake time through every wait; a failure comes back as `error`. */
async function find(client: Client): Promise<unknown> {
  const outcome = find_calendar(client, MAILBOX, 'cal-work').catch((error: unknown) => ({ error }));
  await vi.runAllTimersAsync();
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('find_calendar', () => {
  it('returns the calendar Graph still has, in one request', async () => {
    const { client, urls } = client_for(() => ({ id: 'cal-work', name: 'Work', canEdit: true }));

    await expect(find(client)).resolves.toEqual({
      id: 'cal-work',
      display_name: 'Work',
      is_default: false,
      can_edit: true,
    });
    expect(urls()).toEqual([WORK]);
  });

  it('returns undefined only after the 404 persisted through all three reads', async () => {
    const { client, urls } = client_for(() => {
      throw graph_error(404, 'ErrorItemNotFound');
    });

    await expect(find(client)).resolves.toBeUndefined();
    expect(urls()).toEqual([WORK, WORK, WORK]);
  });

  it('returns the calendar when a 404 clears on the next read', async () => {
    const { client } = client_for((count) => {
      if (count === 1) throw graph_error(404, 'ErrorItemNotFound');
      return { id: 'cal-work', name: 'Work', canEdit: true };
    });

    await expect(find(client)).resolves.toMatchObject({ id: 'cal-work' });
  });

  it('reports another 4xx that persists as GraphUnavailableError, never as gone', async () => {
    const { client } = client_for(() => {
      throw graph_error(400, 'invalidRequest');
    });

    const { error } = (await find(client)) as { error: unknown };

    expect(error).toBeInstanceOf(GraphUnavailableError);
  });
});
