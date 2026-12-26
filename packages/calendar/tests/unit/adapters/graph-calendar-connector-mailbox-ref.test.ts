import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import type { CalendarConnector, MailboxRef } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { describe, expect, it } from 'vitest';

import { GraphCalendarConnector } from '@/adapters/graph-calendar-connector.adapter';

/**
 * Issue #1083. Every Graph request the calendar connector sends addresses the mailbox its
 * `MailboxRef` names, and never the tenant: the tenant only picks the Graph client.
 */

const MAILBOX: MailboxRef = {
  tenant_id: 'tenant-0000-1111',
  mailbox_id: '00000000-0000-0000-0000-00000000beef',
};
const UPLOAD_URL = 'https://upload.example.com/session-1';
const MIB = 1024 * 1024;

/** One answer that satisfies every calendar read and write the connector parses. */
const ANSWER = {
  id: 'graph-id',
  name: 'Work',
  value: [],
  contentBytes: Buffer.from('bytes').toString('base64'),
  uploadUrl: UPLOAD_URL,
  '@odata.deltaLink': 'https://graph.example.com/delta?token=next',
};

/**
 * The calendar listing, with no calendar flagged as the default, so `list_calendars` also reads the
 * default calendar directly and both requests are checked.
 */
const LISTING = { value: [{ id: 'graph-id', name: 'Work' }] };

function recording_connector(): { connector: CalendarConnector; calls: GraphCall[] } {
  const graph = stub_graph_client((call) => (call.url.includes('/calendars?') ? LISTING : ANSWER));
  return {
    connector: new GraphCalendarConnector(graph.client as unknown as Client),
    calls: graph.calls,
  };
}

function attachment(bytes: number) {
  return { name: 'agenda.pdf', is_inline: false, content: Buffer.alloc(bytes, 1) };
}

const WINDOW = { start: '2030-01-01T00:00:00Z', end: '2030-01-02T00:00:00Z', time_zone: 'UTC' };

/** Each connector method, called with `MAILBOX`. */
const CALLS: [string, (c: CalendarConnector) => Promise<unknown>][] = [
  ['list_calendars', (c) => c.list_calendars(MAILBOX)],
  ['find_calendar', (c) => c.find_calendar(MAILBOX, 'cal-1')],
  ['fetch_event_delta', (c) => c.fetch_event_delta(MAILBOX, 'cal-1')],
  ['fetch_series_master', (c) => c.fetch_series_master(MAILBOX, 'evt-1', 'UTC')],
  ['list_event_attachments', (c) => c.list_event_attachments(MAILBOX, 'evt-1')],
  ['fetch_attachment_content', (c) => c.fetch_attachment_content(MAILBOX, 'evt-1', 'att-1')],
  ['list_calendar_events', (c) => c.list_calendar_events(MAILBOX, 'cal-1')],
  ['create_calendar', (c) => c.create_calendar(MAILBOX, 'Work')],
  ['create_event', (c) => c.create_event(MAILBOX, 'cal-1', { subject: 'Standup' })],
  ['list_series_instances', (c) => c.list_series_instances(MAILBOX, 'evt-1', WINDOW)],
  ['update_event', (c) => c.update_event(MAILBOX, 'evt-1', { subject: 'Moved' })],
  ['delete_occurrence', (c) => c.delete_occurrence(MAILBOX, 'occ-1')],
  ['delete_event', (c) => c.delete_event(MAILBOX, 'evt-1')],
  [
    'upload_event_attachment inline',
    (c) => c.upload_event_attachment(MAILBOX, 'evt-1', attachment(1024)),
  ],
  [
    'upload_event_attachment through an upload session',
    (c) => c.upload_event_attachment(MAILBOX, 'evt-1', attachment(3.5 * MIB)),
  ],
];

describe('GraphCalendarConnector addresses the mailbox its ref names (issue #1083)', () => {
  it.each(CALLS)('%s', async (_label, call) => {
    const { connector, calls } = recording_connector();

    await call(connector);

    const urls = calls.map((sent) => sent.url).filter((url) => url !== UPLOAD_URL);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(`/users/${MAILBOX.mailbox_id}/`)).toBe(true);
      expect(url).not.toContain(MAILBOX.tenant_id);
    }
  });
});
