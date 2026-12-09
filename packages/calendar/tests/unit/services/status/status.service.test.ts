import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import { AuthError, ThrottledError } from '@wisecom/atlas-types';
import {
  calendar,
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import {
  calendar_rig,
  type CalendarStores,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX, TENANT } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { STATUS_PEEK_MAX_PAGES } from '@wisecom/atlas-core/services/shared/status-peek/status-peek-limits';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { CalendarBackupService } from '@/services/backup/backup.service';
import { CalendarStatusService } from '@/services/status/status.service';

/** Status and backup services over the same in-memory stores, so a test can run one after the other. */
function harness() {
  const rig = calendar_rig((s: CalendarStores) => ({
    status: new CalendarStatusService(
      {
        ...s.tenant_factory,
        create: () => Promise.reject(new Error('status opened storage for writing')),
      },
      s.connector,
      s.manifests,
      s.cursors,
    ),
    backup: new CalendarBackupService(
      s.tenant_factory,
      s.connector,
      s.manifests,
      s.cursors,
      stub_owner_leases().leases,
    ),
  }));
  const status = () => rig.service.status.check_calendar_status(TENANT, MAILBOX);
  const backup = () => rig.service.backup.backup_calendar(TENANT, MAILBOX);
  return { ...rig, status, backup };
}

/** A backed-up mailbox: one event in each calendar, links `link-default-1` and `link-work-1`. */
async function backed_up() {
  const h = harness();
  h.script.deltas['cal-default'] = delta_of('link-default-1', [calendar_event('e-default')]);
  h.script.deltas['cal-work'] = delta_of('link-work-1', [calendar_event('e-work')]);
  await h.backup();
  h.calls.delta.length = 0;
  return h;
}

describe('CalendarStatusService', () => {
  it('counts each calendar from the link the next backup resumes', async () => {
    const h = await backed_up();
    h.script.deltas['cal-default'] = delta_of(
      'link-default-2',
      [calendar_event('e-new'), calendar_event('e-default', { subject: 'Moved' })],
      ['e-gone'],
    );
    h.script.deltas['cal-work'] = delta_of('link-work-2');

    const result = await h.status();

    const limit = { max_pages: STATUS_PEEK_MAX_PAGES };
    expect(h.calls.delta).toEqual([
      { calendar_id: 'cal-default', delta_link: 'link-default-1', limit },
      { calendar_id: 'cal-work', delta_link: 'link-work-1', limit },
    ]);
    expect(result.calendars).toEqual([
      {
        calendar_id: 'cal-default',
        calendar_name: 'Calendar',
        has_backup: true,
        pending_new: 2,
        pending_removed: 1,
        pending_capped: false,
        checkpoint_expired: false,
        is_up_to_date: false,
      },
      {
        calendar_id: 'cal-work',
        calendar_name: 'Work',
        has_backup: true,
        pending_new: 0,
        pending_removed: 0,
        pending_capped: false,
        checkpoint_expired: false,
        is_up_to_date: true,
      },
    ]);
    expect(result).toMatchObject({
      owner_id: MAILBOX,
      last_snapshot_id: h.manifests.saved[0]?.snapshot_id,
      total_calendars: 2,
      total_pending_changes: 3,
      pending_capped: false,
      is_up_to_date: false,
    });
    expect(result.last_backup_at).toEqual(new Date(h.manifests.saved[0]!.created_at));
    expect(result.unreadable_keys).toBeUndefined();
  });

  it('reports up to date when no calendar has a change', async () => {
    const h = await backed_up();
    h.script.deltas['cal-default'] = delta_of('link-default-2');
    h.script.deltas['cal-work'] = delta_of('link-work-2');

    const result = await h.status();

    expect(result.is_up_to_date).toBe(true);
    expect(result.total_pending_changes).toBe(0);
  });

  it('writes no cursor, manifest or storage object, so the checkpoint stays where it was', async () => {
    const h = await backed_up();
    h.script.deltas['cal-default'] = delta_of('link-default-2', [calendar_event('e-new')]);
    h.script.deltas['cal-work'] = delta_of('link-work-2', [], ['e-work']);
    const cursors_before = [...h.cursors.saved];
    const manifests_before = h.manifests.saved.length;
    const objects_before = { ...h.objects };
    const cursor_save = vi.spyOn(h.cursors, 'save');
    const manifest_save = vi.spyOn(h.manifests, 'save');

    await h.status();
    await h.status();

    expect(cursor_save).not.toHaveBeenCalled();
    expect(manifest_save).not.toHaveBeenCalled();
    expect(h.cursors.saved).toEqual(cursors_before);
    expect(h.cursors.saved.at(-1)?.delta_link_by_calendar).toEqual({
      'cal-default': 'link-default-1',
      'cal-work': 'link-work-1',
    });
    expect(h.manifests.saved).toHaveLength(manifests_before);
    expect(h.objects).toEqual(objects_before);
  });

  it('leaves the links in place, so the next backup reads the changes the peek counted, events far in the past and future included', async () => {
    const h = await backed_up();
    const old_event = calendar_event('e-2001', {
      start: { dateTime: '2001-03-01T09:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2001-03-01T10:00:00.0000000', timeZone: 'UTC' },
    });
    const far_event = calendar_event('e-2090', {
      start: { dateTime: '2090-03-01T09:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2090-03-01T10:00:00.0000000', timeZone: 'UTC' },
    });
    h.script.deltas['cal-default'] = delta_of('link-default-2', [old_event, far_event]);
    h.script.deltas['cal-work'] = delta_of('link-work-2', [], ['e-work']);

    const status = await h.status();
    const status_reads = h.calls.delta.splice(0).map(({ calendar_id, delta_link }) => ({
      calendar_id,
      delta_link,
    }));
    const run = await h.backup();

    // The backup reads the very links the peek read, because the peek left the cursor alone, and
    // without the peek's page limit. Here each delta item is a distinct change the backup stores,
    // so the totals agree; in general the peek counts delta items, which can exceed what the
    // backup changes (an event created and deleted since the last run counts once and stores
    // nothing).
    expect(h.calls.delta).toEqual(status_reads);
    expect(status.total_pending_changes).toBe(3);
    expect(run.summary.events_changed + run.summary.events_removed).toBe(3);
  });

  it('reports every calendar as never backed up, reading no delta, for a mailbox never backed up', async () => {
    const h = harness();

    const result = await h.status();

    expect(h.calls.delta).toEqual([]);
    expect(result.last_backup_at).toBeUndefined();
    expect(result.last_snapshot_id).toBeUndefined();
    expect(result.calendars.map((c) => [c.calendar_id, c.has_backup, c.is_up_to_date])).toEqual([
      ['cal-default', false, false],
      ['cal-work', false, false],
    ]);
    expect(result.total_pending_changes).toBe(0);
    expect(result.is_up_to_date).toBe(false);
  });

  it('peeks only the calendars a backup reads: read-only ones are skipped, the default never', async () => {
    const h = harness();
    h.script.calendars = [
      calendar('cal-default', 'Calendar', { is_default: true, can_edit: false }),
      calendar('cal-birthdays', 'Birthdays', { can_edit: false }),
    ];
    h.script.deltas['cal-default'] = delta_of('link-default-1', [calendar_event('e-default')]);
    await h.backup();
    h.calls.delta.length = 0;

    const result = await h.status();

    expect(result.total_calendars).toBe(1);
    expect(result.calendars.map((c) => c.calendar_id)).toEqual(['cal-default']);
    expect(h.calls.delta.map((c) => c.calendar_id)).toEqual(['cal-default']);
  });

  it('counts the full re-read when Graph rejected the stored link, as the next backup reads it', async () => {
    const h = await backed_up();
    const everything = [calendar_event('e-default'), calendar_event('e-a'), calendar_event('e-b')];
    h.script.deltas['cal-default'] = delta_of('link-default-fresh', everything, [], true);
    h.script.deltas['cal-work'] = delta_of('link-work-2');

    const result = await h.status();

    expect(result.calendars[0]).toMatchObject({
      has_backup: true,
      pending_new: 3,
      checkpoint_expired: true,
      is_up_to_date: false,
    });
    expect(result.calendars[1]?.checkpoint_expired).toBe(false);
    expect(h.cursors.saved.at(-1)?.delta_link_by_calendar['cal-default']).toBe('link-default-1');
  });

  it('reports a calendar whose read stopped at the page cap as a lower bound', async () => {
    const h = await backed_up();
    const first_pages = [calendar_event('e-a'), calendar_event('e-b')];
    h.script.deltas['cal-default'] = { ...delta_of('', first_pages), capped: true };
    h.script.deltas['cal-work'] = delta_of('link-work-2');

    const result = await h.status();

    expect(result.calendars[0]).toMatchObject({ pending_new: 2, pending_capped: true });
    expect(result.calendars[1]?.pending_capped).toBe(false);
    expect(result).toMatchObject({ total_pending_changes: 2, pending_capped: true });
  });

  it('records a calendar whose peek failed and still checks the others', async () => {
    const h = await backed_up();
    h.script.deltas['cal-default'] = delta_of('link-default-2');
    h.script.deltas['cal-work'] = delta_of('link-work-2');
    h.script.hooks = {
      delta: (calendar_id) =>
        calendar_id === 'cal-work' ? new ThrottledError('retry budget exhausted') : undefined,
    };

    const result = await h.status();

    expect(result.calendars[0]?.is_up_to_date).toBe(true);
    expect(result.calendars[1]).toMatchObject({
      is_up_to_date: false,
      peek_error: 'ThrottledError: retry budget exhausted',
    });
    expect(result.is_up_to_date).toBe(false);
  });

  it('rejects with AuthError when Graph refuses the peek', async () => {
    const h = await backed_up();
    h.script.hooks = { delta: () => new AuthError('Graph returned 403') };

    await expect(h.status()).rejects.toBeInstanceOf(AuthError);
  });

  it('names an unreadable newer manifest and reads no link, as the backup would read in full', async () => {
    const h = await backed_up();
    const readable = h.manifests.saved[0];
    h.manifests.find_latest_readable = async () => ({
      manifest: readable,
      unreadable_keys: ['calendar/manifests/damaged.json'],
    });

    const result = await h.status();

    expect(h.calls.delta).toEqual([]);
    expect(result.unreadable_keys).toEqual(['calendar/manifests/damaged.json']);
    expect(result.calendars.every((c) => !c.has_backup)).toBe(true);
  });
});
