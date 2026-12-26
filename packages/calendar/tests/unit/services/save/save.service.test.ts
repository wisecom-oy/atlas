import 'reflect-metadata';

import { mkdtemp, rm, stat } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { NotFoundError, type CalendarEventEntry } from '@wisecom/atlas-types';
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
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { CalendarSaveService } from '@/services/save/save.service';

function event(id: string, subject: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: 'singleInstance',
    subject,
    start: { dateTime: '2030-02-01T09:00:00.0000000', timeZone: 'UTC' },
    end: { dateTime: '2030-02-01T10:00:00.0000000', timeZone: 'UTC' },
    ...extra,
  };
}

function rig(build: (objects: Record<string, Buffer>) => CalendarEventEntry[]) {
  const { ctx, objects } = stub_tenant_context();
  const manifests = memory_calendar_manifests();
  save_snapshot(manifests, build(objects));
  return {
    service: new CalendarSaveService(tenant_factory_for(ctx), manifests),
    objects,
    manifests,
  };
}

function standup_and_review(objects: Record<string, Buffer>): CalendarEventEntry[] {
  return [
    stored_event(objects, 'src-work', event('e-review', 'Review')),
    stored_event(objects, 'src-default', event('e-standup', 'Standup'), [
      stored_file(objects, 'att-1', 'agenda.pdf', 'PDF bytes'),
    ]),
  ];
}

async function save_to_stream(service: CalendarSaveService) {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  const ended = new Promise((resolve) => stream.on('end', resolve));
  const result = await service.save_snapshot('tenant-1', MAILBOX, {
    snapshot_id: SNAPSHOT,
    output: stream,
  });
  await ended;
  const entries = read_zip_entries(Buffer.concat(chunks));
  const index = JSON.parse(entries.get('calendar.json')?.toString('utf8') ?? 'null');
  return { result, entries, index };
}

describe('CalendarSaveService', () => {
  it.skipIf(platform() === 'win32')(
    'writes an owner-only archive, or the mode the caller asks for (issue #1144)',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'atlas-calendar-mode-'));
      try {
        const { service } = rig(standup_and_review);
        const save_with = async (name: string, options: { output_mode?: number }) => {
          const output_path = join(dir, name);
          await service.save_snapshot('tenant-1', MAILBOX, {
            snapshot_id: SNAPSHOT,
            output_path,
            ...options,
          });
          return (await stat(output_path)).mode & 0o777;
        };

        expect(await save_with('default.zip', {})).toBe(0o600);
        expect(await save_with('shared.zip', { output_mode: 0o640 })).toBe(0o640);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it('writes one .ics per calendar, each event as JSON, and its attachments as files', async () => {
    const { service } = rig(standup_and_review);

    const { result, entries, index } = await save_to_stream(service);

    expect(result).toMatchObject({
      calendars_saved: 2,
      events_saved: 2,
      attachments_saved: 1,
      errors: [],
      warnings: [],
      interrupted: false,
    });
    const paths = [...entries.keys()];
    expect(paths).toEqual([
      expect.stringMatching(/^calendars\/Calendar-[0-9a-f]{8}\/events\/Standup-[0-9a-f]{8}\.json$/),
      expect.stringMatching(
        /^calendars\/Calendar-[0-9a-f]{8}\/attachments\/Standup-[0-9a-f]{8}\/agenda-[0-9a-f]{8}\.pdf$/,
      ),
      expect.stringMatching(/^calendars\/Work-[0-9a-f]{8}\/events\/Review-[0-9a-f]{8}\.json$/),
      expect.stringMatching(/^calendars\/Calendar-[0-9a-f]{8}\/calendar\.ics$/),
      expect.stringMatching(/^calendars\/Work-[0-9a-f]{8}\/calendar\.ics$/),
      'calendar.json',
    ]);
    expect(entries.get(paths[1] ?? '')?.toString()).toBe('PDF bytes');
    const ics = entries.get(paths[3] ?? '')?.toString('utf8') ?? '';
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics).toContain('X-WR-CALNAME:Calendar\r\n');
    expect(ics).toContain('SUMMARY:Standup\r\n');
    expect(ics).toContain('DTSTAMP:20300101T000000Z\r\n');
    expect(ics).not.toContain('Review');
    expect(index).toMatchObject({
      snapshot_id: SNAPSHOT,
      complete: true,
      events_in_snapshot: 2,
      events_not_reached: 0,
      left_out: [],
    });
  });

  it('names a damaged event and a missing attachment instead of writing a silently shorter archive', async () => {
    const { service, objects, manifests } = rig(standup_and_review);
    const [review, standup] = manifests.saved[0]?.entries ?? [];
    delete objects[review?.storage_key ?? ''];
    objects[standup?.attachments?.[0]?.storage_key ?? ''] = Buffer.from('tampered');

    const { result, entries, index } = await save_to_stream(service);

    expect(result.events_saved).toBe(1);
    expect(result.errors).toEqual([
      'event "Standup": attachment "agenda.pdf" left out, object does not match its recorded checksum',
      'event "Review": left out, object is missing from storage',
    ]);
    expect([...entries.keys()].some((path) => path.endsWith('.pdf'))).toBe(false);
    expect(index).toMatchObject({
      complete: false,
      left_out: [
        { event_id: 'e-standup', object: 'attachment', attachment_name: 'agenda.pdf' },
        { event_id: 'e-review', object: 'event' },
      ],
    });
  });

  it('reports what the .ics could not express as a warning, with the event named', async () => {
    const { service } = rig((objects) => [
      stored_event(
        objects,
        'src-default',
        event('e-lunar', 'Festival', {
          type: 'seriesMaster',
          recurrence: { pattern: { type: 'lunar' }, range: { type: 'noEnd' } },
        }),
      ),
    ]);

    const { result, index } = await save_to_stream(service);

    expect(result.warnings).toEqual([
      'event "Festival": recurrence pattern "lunar" has no iCalendar form; the .ics holds only the first occurrence',
    ]);
    expect(result.errors).toEqual([]);
    expect(index.events[0].not_expressed_in_ics).toHaveLength(1);
  });

  it('refuses an unknown snapshot', async () => {
    const { service } = rig(standup_and_review);
    await expect(
      service.save_snapshot('tenant-1', MAILBOX, {
        snapshot_id: 'cal-snap-missing',
        output: new PassThrough(),
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
