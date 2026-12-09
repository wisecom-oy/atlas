import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { NotFoundError, UnreadableObjectsError } from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { memory_calendar_manifests } from '@wisecom/atlas-types/testing/calendar/stub-calendar-repositories';
import {
  MAILBOX,
  SNAPSHOT,
  save_snapshot,
  stored_event,
  stored_file,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { CalendarCatalogService } from '@/services/catalog/catalog.service';

const SERIES = {
  id: 'e-series',
  type: 'seriesMaster',
  subject: 'Planning',
  iCalUId_v2: 'kept as Graph wrote it',
  attendees: [{ emailAddress: { address: 'guest@example.com' } }],
  exceptionOccurrences: [{ id: 'occ-1', originalStart: '2030-01-08T09:00:00Z' }],
};

function rig() {
  const { ctx, objects } = stub_tenant_context();
  const manifests = memory_calendar_manifests();
  save_snapshot(manifests, [
    stored_event(objects, 'src-work', SERIES, [
      stored_file(objects, 'att-1', 'agenda.pdf', 'PDF bytes'),
    ]),
    stored_event(objects, 'src-default', {
      id: 'e-other',
      type: 'singleInstance',
      subject: 'Call',
    }),
  ]);
  const service = new CalendarCatalogService(tenant_factory_for(ctx), manifests);
  return { service, objects, manifests };
}

describe('CalendarCatalogService reads', () => {
  it('returns a stored event as Graph returned it, with its calendar and captured attachments', async () => {
    const { service } = rig();

    const read = await service.read_event('tenant-1', MAILBOX, SNAPSHOT, 'e-series');

    expect(read).toEqual({
      snapshot_id: SNAPSHOT,
      event_id: 'e-series',
      calendar_id: 'src-work',
      calendar_name: 'Work',
      event_type: 'seriesMaster',
      event: SERIES,
      attachments: [
        {
          attachment_id: 'att-1',
          name: 'agenda.pdf',
          content_type: 'application/pdf',
          is_inline: false,
          content_id: undefined,
          size_bytes: 9,
        },
      ],
    });
  });

  it('returns one captured attachment with its bytes', async () => {
    const { service } = rig();

    const attachment = await service.read_event_attachment(
      'tenant-1',
      MAILBOX,
      SNAPSHOT,
      'e-series',
      'att-1',
    );

    expect(attachment).toMatchObject({ name: 'agenda.pdf', event_id: 'e-series' });
    expect(attachment.content.toString()).toBe('PDF bytes');
  });

  it('rejects with NotFoundError for an event, attachment or snapshot the backup does not hold', async () => {
    const { service } = rig();

    await expect(
      service.read_event('tenant-1', MAILBOX, SNAPSHOT, 'e-none'),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      service.read_event('tenant-1', MAILBOX, 'cal-snap-none', 'e-series'),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      service.read_event_attachment('tenant-1', MAILBOX, SNAPSHOT, 'e-other', 'att-1'),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('names the key of a missing attachment and still reads its event', async () => {
    const { service, objects, manifests } = rig();
    const key = manifests.saved[0]?.entries[0]?.attachments?.[0]?.storage_key ?? '';
    delete objects[key];

    const err = await service
      .read_event_attachment('tenant-1', MAILBOX, SNAPSHOT, 'e-series', 'att-1')
      .catch((reason: unknown) => reason);

    expect(err).toBeInstanceOf(UnreadableObjectsError);
    expect((err as UnreadableObjectsError).unreadable_keys).toEqual([key]);
    await expect(
      service.read_event('tenant-1', MAILBOX, SNAPSHOT, 'e-series'),
    ).resolves.toMatchObject({ event_id: 'e-series' });
  });
});
