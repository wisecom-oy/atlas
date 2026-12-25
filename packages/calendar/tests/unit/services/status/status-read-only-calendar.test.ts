import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { MissingGraphPermissionsError } from '@wisecom/atlas-types';
import {
  calendar,
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX, TENANT } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { CalendarBackupService } from '@/services/backup/backup.service';
import { CalendarStatusService } from '@/services/status/status.service';

/** Backs up `Calendar` and `Work`, then makes `Work` read-only next to a Birthdays calendar. */
async function work_turned_read_only() {
  const h = calendar_rig((s) => ({
    status: new CalendarStatusService(s.tenant_factory, s.connector, s.manifests, s.cursors),
    backup: new CalendarBackupService(
      s.tenant_factory,
      s.connector,
      s.manifests,
      s.cursors,
      stub_owner_leases().leases,
    ),
  }));
  h.script.deltas['cal-work'] = delta_of('work-1', [calendar_event('e-work')]);
  await h.service.backup.backup_calendar(TENANT, MAILBOX);
  h.script.calendars = [
    calendar('cal-default', 'Calendar', { is_default: true }),
    calendar('cal-work', 'Work', { can_edit: false }),
    calendar('cal-birthdays', 'Birthdays', { can_edit: false }),
  ];
  h.script.deltas['cal-default'] = delta_of('default-2');
  return h;
}

// Issue #1132: status covers the calendars the backup covers.
describe('calendar status of a backed-up calendar that turned read-only', () => {
  it('checks it, and still leaves out a read-only calendar no snapshot holds', async () => {
    const h = await work_turned_read_only();
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-work-2')]);

    const result = await h.service.status.check_calendar_status(TENANT, MAILBOX);

    expect(result.calendars.map((row) => row.calendar_id)).toEqual(['cal-default', 'cal-work']);
    expect(result.calendars[1]).toMatchObject({ pending_new: 1, is_up_to_date: false });
    expect(result.total_calendars).toBe(2);
  });

  it('marks only that calendar as failed when Graph refuses to read it', async () => {
    const h = await work_turned_read_only();
    h.script.hooks = {
      delta: (id) =>
        id === 'cal-work'
          ? new MissingGraphPermissionsError('Access is denied', { status_code: 403 })
          : undefined,
    };

    const result = await h.service.status.check_calendar_status(TENANT, MAILBOX);

    expect(result.calendars[0]).toMatchObject({ is_up_to_date: true });
    expect(result.calendars[1]?.peek_error).toContain('Access is denied');
  });
});
