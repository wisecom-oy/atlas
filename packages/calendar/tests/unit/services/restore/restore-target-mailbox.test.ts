import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import 'reflect-metadata';

import type { CalendarConnector, MailboxRef } from '@wisecom/atlas-types';
import {
  calendar,
  calendar_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  PENDING_TAG_ID,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
  stored_file,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { beforeAll, describe, expect, it } from 'vitest';

import { CalendarRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1083. A restore can write into another mailbox than the one the snapshot was taken of,
 * so every Graph call it makes must name the target. The snapshot of `MAILBOX` is restored into
 * `TARGET` and each connector call is checked for the mailbox it was addressed to.
 */

const SOURCE: MailboxRef = { tenant_id: TENANT, mailbox_id: MAILBOX };
const TARGET: MailboxRef = {
  tenant_id: TENANT,
  mailbox_id: '00000000-0000-0000-0000-00000000beef',
};

/** Every write a calendar restore makes, and the target reads it makes to avoid duplicates. */
const TARGET_METHODS = [
  'list_calendars',
  'create_calendar',
  'list_calendar_events',
  'delete_event',
  'create_event',
  'upload_event_attachment',
  'list_series_instances',
  'update_event',
  'delete_occurrence',
] as const satisfies readonly (keyof CalendarConnector)[];

/** The reads a backup makes of the source mailbox, which a restore takes from storage instead. */
const SOURCE_READ_METHODS = [
  'fetch_event_delta',
  'fetch_series_master',
  'list_event_attachments',
  'fetch_attachment_content',
] as const satisfies readonly (keyof CalendarConnector)[];

/** A weekly series with one moved and one cancelled occurrence, backed up from `Work`. */
const SERIES = calendar_event('e-series', {
  type: 'seriesMaster',
  subject: 'Standup',
  start: { dateTime: '2030-01-20T09:00:00', timeZone: 'UTC' },
  exceptionOccurrences: [{ originalStart: '2030-01-20T09:00:00Z', subject: 'Standup moved' }],
  cancelledOccurrences: ['OID.AAMk-series.2030-01-21'],
});

/** The restored series' occurrences, as `list_series_instances` returns them. */
const OCCURRENCES = [
  calendar_event('inst-1', {
    type: 'occurrence',
    originalStart: '2030-01-20T09:00:00Z',
    start: { dateTime: '2030-01-20T09:00:00.0000000', timeZone: 'UTC' },
  }),
  calendar_event('inst-2', {
    type: 'occurrence',
    originalStart: '2030-01-21T09:00:00Z',
    start: { dateTime: '2030-01-21T09:00:00.0000000', timeZone: 'UTC' },
  }),
];

/**
 * Restores a snapshot that reaches every write: a calendar the target lacks, an event with an
 * attachment that an earlier restore left incomplete in the target, and a series with an exception
 * and a cancellation. Returns the rig after the restore.
 */
async function restore_into_target() {
  const rig = calendar_rig(
    (s) =>
      new CalendarRestoreService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        stub_owner_leases().leases,
      ),
  );
  rig.script.calendars = [calendar('cal-default', 'Calendar', { is_default: true })];
  rig.script.target_events['cal-default'] = [
    calendar_event('left-incomplete', {
      iCalUId: 'uid-other',
      singleValueExtendedProperties: [{ id: PENDING_TAG_ID, value: 'e-1' }],
    }),
  ];
  // The created calendar and events share one id counter, so either event may be the series.
  rig.script.instances = { 'evt-new-2': OCCURRENCES, 'evt-new-3': OCCURRENCES };
  const file = stored_file(rig.objects, 'att-1', 'agenda.pdf', 'PDF-BYTES');
  save_snapshot(rig.manifests, [
    stored_event(rig.objects, 'src-default', calendar_event('e-1'), [file]),
    stored_event(rig.objects, 'src-work', SERIES),
  ]);

  const result = await rig.service.restore_calendar(TENANT, MAILBOX, {
    snapshot_id: SNAPSHOT,
    target_mailbox_id: TARGET.mailbox_id,
  });
  expect(result.errors).toEqual([]);
  expect(result.events_restored).toBe(2);
  return rig;
}

describe('calendar restore into another mailbox (issue #1083)', () => {
  let rig: Awaited<ReturnType<typeof restore_into_target>>;

  beforeAll(async () => {
    rig = await restore_into_target();
  });

  it.each(TARGET_METHODS)('sends %s to the target mailbox', (method) => {
    const mailboxes = rig.calls.mailboxes
      .filter((call) => call.method === method)
      .map((call) => call.mailbox);

    expect(mailboxes.length).toBeGreaterThan(0);
    expect(mailboxes).toEqual(mailboxes.map(() => TARGET));
  });

  it('reads the snapshot from storage, never from the source mailbox', () => {
    const methods = rig.calls.mailboxes.map((call) => call.method);

    expect(methods.filter((method) => SOURCE_READ_METHODS.includes(method as never))).toEqual([]);
    expect(rig.calls.mailboxes.map((call) => call.mailbox)).not.toContainEqual(SOURCE);
  });
});
