import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type { CalendarSnapshotManifest } from '@wisecom/atlas-types';
import { UnreadableObjectsError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  MAILBOX,
  SOURCE_CALENDARS,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';
import { CalendarStatsService } from '@/services/stats/stats.service';
import { calendar_manifest_key, calendar_summary_key } from '@/services/shared/storage-keys';

/** A snapshot with `events` events of 100 bytes in the default calendar, one with a 50-byte file. */
function manifest(
  snapshot_id: string,
  created_at: string,
  events: number,
): CalendarSnapshotManifest {
  const entries = Array.from({ length: events }, (_, index) => ({
    event_id: `e-${index}`,
    calendar_id: 'src-default',
    event_type: 'singleInstance',
    storage_key: `calendar/data/${MAILBOX}/e-${index}`,
    checksum: `c-${index}`,
    size_bytes: 100,
    ...(index === 0
      ? {
          attachments: [
            {
              attachment_id: 'a-0',
              name: 'agenda.pdf',
              is_inline: false,
              storage_key: `calendar/attachments/${MAILBOX}/a-0`,
              checksum: 'a-0',
              size_bytes: 50,
            },
          ],
        }
      : {}),
  }));
  return {
    id: snapshot_id,
    tenant_id: 'tenant-1',
    mailbox_id: MAILBOX,
    snapshot_id,
    created_at,
    total_events: events,
    total_size_bytes: events * 100 + (events > 0 ? 50 : 0),
    calendars: SOURCE_CALENDARS,
    entries,
  };
}

/** Three snapshots over two months in encrypted storage, with storage calls recorded. */
async function rig() {
  const harness = in_memory_tenant_context();
  const repo = new S3CalendarManifestRepository();
  await repo.save(harness.ctx, manifest('cal-snap-1-abc', '2026-04-01T00:00:00.000Z', 1));
  await repo.save(harness.ctx, manifest('cal-snap-2-abc', '2026-04-20T00:00:00.000Z', 2));
  await repo.save(harness.ctx, manifest('cal-snap-3-abc', '2026-05-02T00:00:00.000Z', 3));
  const storage = harness.ctx.storage;
  const reads = {
    get: vi.spyOn(storage, 'get'),
    get_with_etag: vi.spyOn(storage, 'get_with_etag'),
    list: vi.spyOn(storage, 'list'),
  };
  const writes = [vi.spyOn(storage, 'put'), vi.spyOn(storage, 'delete'), vi.spyOn(storage, 'copy')];
  const tenant_factory = {
    ...tenant_factory_for(harness.ctx),
    create: () => Promise.reject(new Error('stats opened storage for writing')),
  };
  const service = new CalendarStatsService(tenant_factory, repo);
  const stats = () => service.get_calendar_stats('tenant-1', MAILBOX);
  return { harness, reads, writes, stats };
}

function snapshot_bytes(harness: ReturnType<typeof in_memory_tenant_context>) {
  return harness.keys().map((key) => [key, harness.raw(key)?.toString('base64')]);
}

describe('CalendarStatsService', () => {
  it('reports the history and the newest snapshot, reading the index and one manifest', async () => {
    const { reads, stats } = await rig();

    const result = await stats();

    expect(result).toMatchObject({
      owner_id: MAILBOX,
      snapshot_count: 3,
      first_backup_at: '2026-04-01T00:00:00.000Z',
      latest_backup_at: '2026-05-02T00:00:00.000Z',
      latest_snapshot_id: 'cal-snap-3-abc',
      total_events: 3,
      total_size_bytes: 350,
      attachment_count: 1,
      attachment_size_bytes: 50,
      monthly_breakdown: [
        { month: '2026-04', snapshot_count: 2, event_count: 2, size_bytes: 250 },
        { month: '2026-05', snapshot_count: 1, event_count: 3, size_bytes: 350 },
      ],
    });
    expect(result.calendars.map((c) => [c.calendar_name, c.event_count])).toEqual([
      ['Calendar', 3],
      ['Work', 0],
    ]);
    // The summary index, the manifest key listing, and the newest manifest: no older manifest.
    expect(reads.get_with_etag.mock.calls).toEqual([[calendar_summary_key(MAILBOX)]]);
    expect(reads.list).toHaveBeenCalledTimes(1);
    expect(reads.get.mock.calls).toEqual([[calendar_manifest_key(MAILBOX, 'cal-snap-3-abc')]]);
  });

  it('writes nothing to storage', async () => {
    const { harness, writes, stats } = await rig();
    const before = snapshot_bytes(harness);

    await stats();

    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(snapshot_bytes(harness)).toEqual(before);
  });

  it('reports zero totals for a mailbox never backed up', async () => {
    const { harness } = await rig();
    const repo = new S3CalendarManifestRepository();
    const service = new CalendarStatsService(tenant_factory_for(harness.ctx), repo);

    const result = await service.get_calendar_stats(
      'tenant-1',
      '00000000-0000-0000-0000-00000000ef01',
    );

    expect(result).toMatchObject({ snapshot_count: 0, total_events: 0, calendars: [] });
    expect(result.latest_backup_at).toBeUndefined();
  });

  it('raises UnreadableObjectsError naming a damaged newest manifest', async () => {
    const { harness, stats } = await rig();
    const key = calendar_manifest_key(MAILBOX, 'cal-snap-3-abc');
    harness.set_raw(key, Buffer.from('not ciphertext'));

    const error = await stats().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(UnreadableObjectsError);
    expect((error as UnreadableObjectsError).unreadable_keys).toEqual([key]);
  });

  it('raises UnreadableObjectsError naming a damaged manifest the index has no row for', async () => {
    const { harness, stats } = await rig();
    harness.remove(calendar_summary_key(MAILBOX));
    const key = calendar_manifest_key(MAILBOX, 'cal-snap-1-abc');
    harness.set_raw(key, Buffer.from('not ciphertext'));

    const error = await stats().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(UnreadableObjectsError);
    expect((error as UnreadableObjectsError).unreadable_keys).toEqual([key]);
  });
});
