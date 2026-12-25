import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarConnector } from '@wisecom/atlas-types';
import {
  calendar,
  calendar_event,
  delta_of,
  fake_calendar_connector,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import {
  ALL_ITEMS,
  back_up_after_killed_erasures,
  back_up_with_retained_head,
} from '@wisecom/atlas-types/testing/tenant-context/erased-owner-drill';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { S3CalendarDeltaCursorRepository } from '@/adapters/s3-calendar-delta-cursor-repository.adapter';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';
import { CalendarBackupService } from '@/services/backup/backup.service';
import { CalendarDeletionService } from '@/services/deletion/deletion.service';
import { CalendarStatusService } from '@/services/status/status.service';

/**
 * Issue #1154: Object Lock kept the head manifest through a mailbox deletion. The next backup
 * carried its entries over, although the deletion had removed the payloads of the unlocked ones.
 */
const TENANT = 'tenant-test';
const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function rig() {
  const bucket = versioned_tenant_bucket(TENANT);
  const events: string[] = [];
  const links: (string | undefined)[] = [];
  const fake = fake_calendar_connector();
  fake.script.calendars = [calendar('cal-default', 'Calendar', { is_default: true })];
  const connector: CalendarConnector = {
    ...fake.connector,
    fetch_event_delta: async (_mailbox, calendar_id, link) => {
      if (calendar_id === 'cal-shared') return delta_of('shared:0');
      links.push(link);
      const since = link === undefined ? 0 : Number(link.split(':')[1]);
      const listed = events.slice(since).map((id) => calendar_event(id));
      return delta_of(`link:${events.length}`, listed);
    },
  };
  const manifests = new S3CalendarManifestRepository();
  const cursors = new S3CalendarDeltaCursorRepository();
  const { leases } = stub_owner_leases();
  const backups = new CalendarBackupService(bucket.factory, connector, manifests, cursors, leases);
  const deletion = new CalendarDeletionService(bucket.factory, leases);
  const status = new CalendarStatusService(bucket.factory, connector, manifests, cursors);
  return {
    bucket,
    links,
    share_calendar: (can_edit: boolean): void => {
      const [default_calendar] = fake.script.calendars;
      fake.script.calendars = [default_calendar!, calendar('cal-shared', 'Shared', { can_edit })];
    },
    add_item: (id: string) => void events.push(id),
    back_up: async (force_full = false) => {
      vi.advanceTimersByTime(1000);
      const result = await backups.backup_calendar(TENANT, MAILBOX, { force_full });
      return result.snapshot?.snapshot_id;
    },
    backed_up_calendars: async () => {
      const { manifest } = await manifests.find_latest_readable(bucket.ctx, MAILBOX);
      return manifest?.calendars.map((record) => record.calendar_id);
    },
    erase: () => deletion.delete_mailbox_data(TENANT, MAILBOX),
    delete_snapshot: (id: string) => deletion.delete_snapshot(TENANT, MAILBOX, id),
    status: () => status.check_calendar_status(TENANT, MAILBOX),
    restorable: async () => {
      const { manifest } = await manifests.find_latest_readable(bucket.ctx, MAILBOX);
      const found: string[] = [];
      for (const entry of manifest?.entries ?? []) {
        if (await bucket.storage.exists(entry.storage_key)) found.push(entry.event_id);
      }
      return found.sort();
    },
  };
}

// Snapshots are ordered by the time in their id, so every run gets a second of its own.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a calendar backup after a mailbox deletion that kept the head manifest', () => {
  it('reads every calendar in full, and its snapshot restores every event', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    expect(await h.erase()).toMatchObject({ retained_manifests: 1, deleted_manifests: 1 });

    expect(await h.back_up()).toBeDefined();

    expect(h.links.at(-1)).toBeUndefined();
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('resumes again on the run after the full one', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.back_up();

    expect(await h.back_up()).toBeUndefined();

    expect(h.links.at(-1)).toBe('link:4');
  });

  it('reads in full again when the snapshot written after the deletion is deleted', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.delete_snapshot((await h.back_up()) ?? '');

    await h.back_up();

    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('restores every event after a deletion killed at any write', async () => {
    const runs = await back_up_after_killed_erasures(rig);

    expect(runs.length).toBeGreaterThan(3);
    expect(runs.filter((run) => run.restorable.join() !== ALL_ITEMS.join())).toEqual([]);
  });

  it('reports every calendar as not backed up until that backup ran', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();

    expect((await h.status()).is_up_to_date).toBe(false);
    await h.back_up();
    expect((await h.status()).is_up_to_date).toBe(true);
  });
});

describe('a forced full calendar backup of an unchanged mailbox', () => {
  it('writes a new snapshot that restores every event', async () => {
    const h = rig();
    const first = await back_up_with_retained_head(h);

    const forced = await h.back_up(true);

    expect(forced).toBeDefined();
    expect(forced).not.toBe(first);
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });
});

// A read-only calendar is backed up only while a snapshot the run builds on holds it (#1132), and
// a run after an erasure builds on none (#1154).
describe('calendar status of a read-only calendar only an erased snapshot holds', () => {
  it('leaves it out, as the next backup does', async () => {
    const h = rig();
    h.share_calendar(true);
    await back_up_with_retained_head(h);
    h.share_calendar(false);
    const before_erasure = await h.status();
    await h.erase();

    const after_erasure = await h.status();
    await h.back_up();

    const checked = (status: typeof after_erasure) => status.calendars.map((c) => c.calendar_id);
    expect(checked(before_erasure)).toEqual(['cal-default', 'cal-shared']);
    expect(await h.backed_up_calendars()).toEqual(['cal-default']);
    expect(checked(after_erasure)).toEqual(['cal-default']);
    expect(after_erasure.total_calendars).toBe(1);
  });
});
