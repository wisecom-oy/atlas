import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import {
  graph_error,
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';

import { GraphCalendarConnector } from '@/adapters/graph-calendar-connector.adapter';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const CALENDAR = 'cal-work';
const STORED_LINK = 'https://graph.example.com/delta?token=stored';
const FRESH_LINK = 'https://graph.example.com/delta?token=fresh';

/** A delta of `pages` pages, one event each; a request for the stored link gets `stored`. */
function paged_delta(pages: number, stored: (call: GraphCall) => unknown = () => undefined) {
  const graph = stub_graph_client((call) => {
    if (call.url === STORED_LINK) {
      const answer = stored(call);
      if (answer !== undefined) return answer;
    }
    const page = Number(new URL(call.url, 'https://graph.example.com').searchParams.get('p') ?? 1);
    const last = page >= pages;
    return {
      value: [{ id: `e${page}` }],
      ...(last
        ? { '@odata.deltaLink': FRESH_LINK }
        : { '@odata.nextLink': `https://graph.example.com/delta?p=${page + 1}` }),
    };
  });
  const connector = new GraphCalendarConnector(graph.client as unknown as Client);
  return { connector, calls: graph.calls };
}

describe('fetch_event_delta page limit', () => {
  it('stops after max_pages pages and reports the read as capped, with no delta link', async () => {
    const { connector, calls } = paged_delta(8);

    const result = await connector.fetch_event_delta(
      { tenant_id: 't', mailbox_id: MAILBOX },
      CALENDAR,
      undefined,
      {
        max_pages: 3,
      },
    );

    expect(calls).toHaveLength(3);
    expect(result.upserted.map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
    expect(result.capped).toBe(true);
    expect(result.delta_link).toBe('');
  });

  it('is not capped when the limit lands on the final page', async () => {
    const { connector, calls } = paged_delta(3);

    const result = await connector.fetch_event_delta(
      { tenant_id: 't', mailbox_id: MAILBOX },
      CALENDAR,
      undefined,
      {
        max_pages: 3,
      },
    );

    expect(calls).toHaveLength(3);
    expect(result.capped).toBeUndefined();
    expect(result.delta_link).toBe(FRESH_LINK);
  });

  it('reads every page without a limit, the way a backup calls it', async () => {
    const { connector, calls } = paged_delta(12);

    const result = await connector.fetch_event_delta(
      { tenant_id: 't', mailbox_id: MAILBOX },
      CALENDAR,
    );

    expect(calls).toHaveLength(12);
    expect(result.upserted).toHaveLength(12);
    expect(result.capped).toBeUndefined();
    expect(result.delta_link).toBe(FRESH_LINK);
  });

  it('caps the full re-read after an expired link and still reports the reset', async () => {
    const { connector, calls } = paged_delta(8, () => {
      throw graph_error(410, 'SyncStateNotFound', 'The sync state was not found.');
    });

    const result = await connector.fetch_event_delta(
      { tenant_id: 't', mailbox_id: MAILBOX },
      CALENDAR,
      STORED_LINK,
      {
        max_pages: 2,
      },
    );

    // One rejected request for the stored link, then two pages of the full read.
    expect(calls).toHaveLength(3);
    expect(result.reset).toBe(true);
    expect(result.capped).toBe(true);
    expect(result.upserted.map((e) => e.id)).toEqual(['e1', 'e2']);
  });
});
