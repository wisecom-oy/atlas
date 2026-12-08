/**
 * Issue #1054: the event IDs a snapshot listing shows, the entries `get_calendar_snapshot` returns
 * and `atlas calendar list -s` prints, are the IDs `restore_calendar` accepts in `event_ids` and
 * `read_event` reads.
 */
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { CalendarCatalogService } from '@/services/catalog/catalog.service';
import { CalendarRestoreService } from '@/services/restore/restore.service';

/** Catalog and restore services over the same in-memory snapshot of three events. */
function seeded_services() {
  const rig = calendar_rig((s) => ({
    catalog: new CalendarCatalogService(s.tenant_factory, s.manifests),
    restore: new CalendarRestoreService(
      s.tenant_factory,
      s.connector,
      s.manifests,
      stub_owner_leases().leases,
    ),
  }));
  save_snapshot(rig.manifests, [
    stored_event(rig.objects, 'src-default', calendar_event('e-1')),
    stored_event(rig.objects, 'src-default', calendar_event('e-2')),
    stored_event(rig.objects, 'src-work', calendar_event('w-1')),
  ]);
  return rig;
}

describe('listed calendar event IDs (issue #1054)', () => {
  it('restores the one event whose listed ID is selected', async () => {
    const rig = seeded_services();
    const listed = await rig.service.catalog.get_calendar_snapshot(TENANT, MAILBOX, SNAPSHOT);
    const chosen = listed.entries[1]!;

    const result = await rig.service.restore.restore_calendar(TENANT, MAILBOX, {
      snapshot_id: SNAPSHOT,
      event_ids: [chosen.event_id],
    });

    expect(result.unmatched_event_ids).toBeUndefined();
    expect(rig.calls.created_events.map((c) => c.payload['subject'])).toEqual([chosen.subject]);
  });

  it('matches every listed ID, so selecting all of them restores the whole snapshot', async () => {
    const rig = seeded_services();
    const listed = await rig.service.catalog.get_calendar_snapshot(TENANT, MAILBOX, SNAPSHOT);

    const result = await rig.service.restore.restore_calendar(TENANT, MAILBOX, {
      snapshot_id: SNAPSHOT,
      event_ids: listed.entries.map((entry) => entry.event_id),
    });

    expect(result.unmatched_event_ids).toBeUndefined();
    expect(result.events_restored + result.events_skipped).toBe(listed.entries.length);
  });

  it('reads the event a listed ID names', async () => {
    const rig = seeded_services();
    const listed = await rig.service.catalog.get_calendar_snapshot(TENANT, MAILBOX, SNAPSHOT);
    const chosen = listed.entries[2]!;

    const stored = await rig.service.catalog.read_event(TENANT, MAILBOX, SNAPSHOT, chosen.event_id);

    expect(stored.event_id).toBe(chosen.event_id);
    expect(stored.event['subject']).toBe(chosen.subject);
  });
});
