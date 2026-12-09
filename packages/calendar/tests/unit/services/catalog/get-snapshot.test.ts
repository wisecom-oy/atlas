import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type { CalendarSnapshotManifest } from '@wisecom/atlas-types';
import { NotFoundError, UnreadableObjectsError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';
import { CalendarCatalogService } from '@/services/catalog/catalog.service';
import { calendar_manifest_key } from '@/services/shared/storage-keys';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const OTHER_MAILBOX = '00000000-0000-0000-0000-00000000ef01';

function manifest(epoch: number, mailbox_id = MAILBOX): CalendarSnapshotManifest {
  return {
    id: `id-${epoch}`,
    tenant_id: 'tenant-1',
    mailbox_id,
    snapshot_id: `cal-snap-${epoch}-abc`,
    created_at: new Date(epoch).toISOString(),
    total_events: 1,
    total_size_bytes: 10,
    calendars: [{ calendar_id: 'f1', display_name: 'Calendar', is_default: true }],
    entries: [
      {
        event_id: `e-${epoch}`,
        calendar_id: 'f1',
        event_type: 'singleInstance',
        subject: `Event ${epoch}`,
        storage_key: 'k',
        checksum: 'x',
        size_bytes: 10,
      },
    ],
  };
}

/** Three snapshots of the mailbox and one of another, in encrypted storage, with storage calls counted. */
async function rig() {
  const harness = in_memory_tenant_context();
  const repo = new S3CalendarManifestRepository();
  for (const epoch of [1000, 2000, 3000]) await repo.save(harness.ctx, manifest(epoch));
  await repo.save(harness.ctx, manifest(4000, OTHER_MAILBOX));
  const gets = vi.spyOn(harness.ctx.storage, 'get');
  const lists = vi.spyOn(harness.ctx.storage, 'list');
  const service = new CalendarCatalogService(tenant_factory_for(harness.ctx), repo);
  return { harness, service, gets, lists };
}

function flip_last_byte(harness: ReturnType<typeof in_memory_tenant_context>, key: string): void {
  const bytes = Buffer.from(harness.raw(key)!);
  bytes[bytes.length - 1]! ^= 0xff;
  harness.set_raw(key, bytes);
}

describe('CalendarCatalogService.get_calendar_snapshot (#1009)', () => {
  it('returns the manifest listSnapshots returns for that ID, reading only its key', async () => {
    const { service, gets, lists } = await rig();
    const listed = await service.list_calendar_snapshots('tenant-1', MAILBOX);
    gets.mockClear();
    lists.mockClear();

    const read = await service.get_calendar_snapshot('tenant-1', MAILBOX, 'cal-snap-2000-abc');

    expect(read).toEqual(listed.find((m) => m.snapshot_id === 'cal-snap-2000-abc'));
    expect(gets.mock.calls).toEqual([[calendar_manifest_key(MAILBOX, 'cal-snap-2000-abc')]]);
    expect(lists).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown ID', 'cal-snap-9000-abc'],
    ['a snapshot of another mailbox', 'cal-snap-4000-abc'],
  ])('rejects %s with NotFoundError', async (_label, snapshot_id) => {
    const { service } = await rig();

    await expect(service.get_calendar_snapshot('tenant-1', MAILBOX, snapshot_id)).rejects.toThrow(
      NotFoundError,
    );
  });

  it.each(['', '..', `../${OTHER_MAILBOX}/x`])(
    'refuses snapshot ID %j before reading storage',
    async (snapshot_id) => {
      const { service, gets } = await rig();

      await expect(service.get_calendar_snapshot('tenant-1', MAILBOX, snapshot_id)).rejects.toThrow(
        'cannot be used as a storage key segment',
      );
      expect(gets).not.toHaveBeenCalled();
    },
  );

  it('names a damaged manifest key in UnreadableObjectsError', async () => {
    const { harness, service } = await rig();
    const key = calendar_manifest_key(MAILBOX, 'cal-snap-2000-abc');
    flip_last_byte(harness, key);

    const read = service.get_calendar_snapshot('tenant-1', MAILBOX, 'cal-snap-2000-abc');

    await expect(read).rejects.toThrow(UnreadableObjectsError);
    await expect(read).rejects.toMatchObject({ unreadable_keys: [key] });
  });

  it('reads one snapshot while another of the same mailbox is damaged', async () => {
    const { harness, service } = await rig();
    flip_last_byte(harness, calendar_manifest_key(MAILBOX, 'cal-snap-3000-abc'));

    const read = await service.get_calendar_snapshot('tenant-1', MAILBOX, 'cal-snap-1000-abc');

    expect(read.snapshot_id).toBe('cal-snap-1000-abc');
  });
});
