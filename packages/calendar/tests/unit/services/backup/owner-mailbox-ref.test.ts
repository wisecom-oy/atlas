import 'reflect-metadata';

import type { CalendarConnector, MailboxRef } from '@wisecom/atlas-types';
import {
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX, TENANT } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { describe, expect, it } from 'vitest';

import { CalendarBackupService } from '@/services/backup/backup.service';
import { CalendarStatusService } from '@/services/status/status.service';

/** Issue #1083: backup and status read only the mailbox they were asked about. */

const OWNER: MailboxRef = { tenant_id: TENANT, mailbox_id: MAILBOX };

/** Every read a backup makes: calendars, deltas, a series master and an attachment's bytes. */
const BACKUP_READS = [
  'list_calendars',
  'fetch_event_delta',
  'fetch_series_master',
  'list_event_attachments',
  'fetch_attachment_content',
] as const satisfies readonly (keyof CalendarConnector)[];

/** Backup and status services over one rig whose default calendar holds a series with a file. */
function harness() {
  const rig = calendar_rig((s) => ({
    backup: new CalendarBackupService(
      s.tenant_factory,
      s.connector,
      s.manifests,
      s.cursors,
      stub_owner_leases().leases,
    ),
    status: new CalendarStatusService(s.tenant_factory, s.connector, s.manifests, s.cursors),
  }));
  const series = calendar_event('e-series', { type: 'seriesMaster', hasAttachments: true });
  rig.script.deltas['cal-default'] = delta_of('link-default-1', [series]);
  rig.script.series_masters['e-series'] = series;
  rig.script.attachments['e-series'] = [
    { id: 'att-1', name: 'agenda.pdf', kind: 'file', is_inline: false, size: 9 },
  ];
  rig.script.attachment_bytes['att-1'] = Buffer.from('PDF-BYTES');
  return rig;
}

/** The mailboxes the connector calls named, and the methods called. */
function mailbox_calls(rig: ReturnType<typeof harness>) {
  return {
    mailboxes: rig.calls.mailboxes.map((call) => call.mailbox),
    methods: new Set(rig.calls.mailboxes.map((call) => call.method)),
  };
}

describe('calendar reads name the owner mailbox (issue #1083)', () => {
  it('sends every backup read to the backed-up mailbox', async () => {
    const rig = harness();

    await rig.service.backup.backup_calendar(TENANT, MAILBOX);

    const { mailboxes, methods } = mailbox_calls(rig);
    expect([...methods].sort()).toEqual([...BACKUP_READS].sort());
    expect(mailboxes).toEqual(mailboxes.map(() => OWNER));
  });

  it('sends every status peek read to the checked mailbox, normalised', async () => {
    const rig = harness();
    await rig.service.backup.backup_calendar(TENANT, MAILBOX);
    rig.calls.mailboxes.length = 0;

    await rig.service.status.check_calendar_status(TENANT, MAILBOX.toUpperCase());

    const { mailboxes, methods } = mailbox_calls(rig);
    expect([...methods].sort()).toEqual(['fetch_event_delta', 'list_calendars']);
    expect(mailboxes).toEqual(mailboxes.map(() => OWNER));
  });
});
