import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { AuthError, MissingGraphPermissionsError } from '@wisecom/atlas-types';
import {
  calendar,
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { CalendarBackupService } from '@/services/backup/backup.service';

const DEFAULT = calendar('cal-default', 'Calendar', { is_default: true });
const WORK = calendar('cal-work', 'Work');
const SHARED = calendar('cal-shared', 'Shared');
const SHARED_READ_ONLY = calendar('cal-shared', 'Shared', { can_edit: false });

/** A snapshot holding `e-work` and `e-shared`, taken while `Shared` was writable. */
async function backed_up_while_writable() {
  const h = calendar_rig(
    (s) =>
      new CalendarBackupService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        s.cursors,
        stub_owner_leases().leases,
      ),
  );
  h.script.calendars = [DEFAULT, WORK, SHARED];
  h.script.deltas['cal-work'] = delta_of('work-1', [calendar_event('e-work')]);
  h.script.deltas['cal-shared'] = delta_of('shared-1', [calendar_event('e-shared')]);
  await h.service.backup_calendar('tenant-1', MAILBOX);
  h.script.deltas['cal-work'] = delta_of('work-2');
  h.script.deltas['cal-shared'] = delta_of('shared-2');
  h.script.calendars = [DEFAULT, WORK, SHARED_READ_ONLY];
  return h;
}

type Harness = Awaited<ReturnType<typeof backed_up_while_writable>>;

const held_events = (h: Harness): string[] =>
  (h.manifests.saved.at(-1)?.entries ?? []).map((entry) => entry.event_id).sort();
const held_calendars = (h: Harness): string[] =>
  (h.manifests.saved.at(-1)?.calendars ?? []).map((record) => record.calendar_id);

function refused(): MissingGraphPermissionsError {
  return new MissingGraphPermissionsError('Access is denied', {
    permissions: ['Calendars.Read'],
    status_code: 403,
    graph_code: 'ErrorAccessDenied',
  });
}

// Issue #1132: the calendar was skipped, so its events left the snapshot as if they were deleted.
describe('calendar backup of a calendar that turned read-only', () => {
  it('keeps its events and record, and resumes its delta', async () => {
    const h = await backed_up_while_writable();
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-work-2')]);

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(held_events(h)).toEqual(['e-shared', 'e-work', 'e-work-2']);
    expect(held_calendars(h)).toEqual(['cal-default', 'cal-work', 'cal-shared']);
    expect(h.calls.delta.at(-1)).toEqual({ calendar_id: 'cal-shared', delta_link: 'shared-1' });
    expect(result.summary).toMatchObject({
      calendars_scanned: 3,
      calendars_skipped: 0,
      events_removed: 0,
      warnings: [],
      healthy: true,
    });
  });

  it('writes no snapshot when nothing but the access level changed', async () => {
    const h = await backed_up_while_writable();

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.no_snapshot_reason).toBe('no_changes');
  });

  it('records what its owner adds and removes', async () => {
    const h = await backed_up_while_writable();
    h.script.deltas['cal-shared'] = delta_of(
      'shared-2',
      [calendar_event('e-shared-2')],
      ['e-shared'],
    );

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(held_events(h)).toEqual(['e-shared-2', 'e-work']);
    expect(result.summary.events_removed).toBe(1);
  });

  it('reads it from the start on a full run', async () => {
    const h = await backed_up_while_writable();
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-work')]);
    h.script.deltas['cal-shared'] = delta_of('shared-2', [
      calendar_event('e-shared'),
      calendar_event('e-shared-2'),
    ]);

    await h.service.backup_calendar('tenant-1', MAILBOX, { force_full: true });

    expect(h.calls.delta.at(-1)).toEqual({ calendar_id: 'cal-shared', delta_link: undefined });
    expect(held_events(h)).toEqual(['e-shared', 'e-shared-2', 'e-work']);
  });

  it('keeps reading it once it is writable again', async () => {
    const h = await backed_up_while_writable();
    await h.service.backup_calendar('tenant-1', MAILBOX);
    h.script.calendars = [DEFAULT, WORK, SHARED];
    h.script.deltas['cal-shared'] = delta_of('shared-3', [calendar_event('e-shared-3')]);

    await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(h.calls.delta.at(-1)).toEqual({ calendar_id: 'cal-shared', delta_link: 'shared-2' });
    expect(held_events(h)).toEqual(['e-shared', 'e-shared-3', 'e-work']);
  });

  it('removes its events once Graph confirms the calendar gone', async () => {
    const h = await backed_up_while_writable();
    await h.service.backup_calendar('tenant-1', MAILBOX);
    h.script.calendars = [DEFAULT, WORK];

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(h.calls.found_calendars).toEqual(['cal-shared']);
    expect(held_events(h)).toEqual(['e-work']);
    expect(result.summary.events_removed).toBe(1);
  });

  it('keeps its events when the listing leaves it out but a direct read finds it', async () => {
    const h = await backed_up_while_writable();
    h.script.calendars = [DEFAULT, WORK];
    h.script.unlisted_calendars = [SHARED_READ_ONLY];

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(held_events(h)).toEqual(['e-shared', 'e-work']);
    expect(result.summary).toMatchObject({ events_removed: 0, calendars_skipped: 0 });
  });

  it('keeps its events, names it and backs up the rest when Graph refuses to read it', async () => {
    const h = await backed_up_while_writable();
    h.script.deltas['cal-work'] = delta_of('work-2', [calendar_event('e-work-2')]);
    h.script.hooks = { delta: (id) => (id === 'cal-shared' ? refused() : undefined) };

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(held_events(h)).toEqual(['e-shared', 'e-work', 'e-work-2']);
    expect(held_calendars(h)).toContain('cal-shared');
    expect(h.cursors.saved.at(-1)?.delta_link_by_calendar['cal-shared']).toBe('shared-1');
    expect(result.summary).toMatchObject({ events_removed: 0, healthy: false });
    expect(result.summary.errors).toEqual([
      'Calendar Shared failed: the calendar is now read-only and Microsoft Graph refused to ' +
        'read it: Access is denied',
    ]);
  });

  it('still ends the run when a writable calendar is refused', async () => {
    const h = await backed_up_while_writable();
    h.script.hooks = { delta: (id) => (id === 'cal-work' ? refused() : undefined) };

    await expect(h.service.backup_calendar('tenant-1', MAILBOX)).rejects.toBeInstanceOf(AuthError);
  });

  it('keeps its events when its read fails while it is writable', async () => {
    const h = await backed_up_while_writable();
    h.script.calendars = [DEFAULT, WORK, SHARED];
    h.script.hooks = {
      delta: (id) => (id === 'cal-shared' ? new Error('delta failed') : undefined),
    };

    const result = await h.service.backup_calendar('tenant-1', MAILBOX);

    expect(held_events(h)).toEqual(['e-shared', 'e-work']);
    expect(result.summary).toMatchObject({ events_removed: 0, healthy: false });
  });
});
