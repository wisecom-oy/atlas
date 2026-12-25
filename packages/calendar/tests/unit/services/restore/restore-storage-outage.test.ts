import 'reflect-metadata';

import {
  StorageUnavailableError,
  type CalendarRestoreOptions,
  type CalendarRestoreResult,
  type GraphEventPayload,
} from '@wisecom/atlas-types';
import { calendar_event } from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import {
  MAILBOX,
  PENDING_TAG_ID,
  SNAPSHOT,
  TENANT,
  save_snapshot,
  stored_event,
  stored_file,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1230: a storage failure ends a calendar restore, and an event is created only once its
 * attachments were read, so an outage never leaves one without them.
 */

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);

/** What a connection to storage or to Graph raises when it breaks mid-body. */
function dropped_connection(): Error {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
}

let warnings: string[];

beforeEach(() => {
  warnings = [];
  vi.spyOn(logger, 'warn').mockImplementation((text) => void warnings.push(text));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Three events, the second with two attachments, and a storage whose reads can be made to fail. */
async function harness() {
  const leases = stub_owner_leases();
  const rig = calendar_rig(
    (s) => new CalendarRestoreService(s.tenant_factory, s.connector, s.manifests, leases.leases),
  );
  const files = ['agenda.pdf', 'notes.pdf'].map((name) =>
    stored_file(rig.objects, name, name, `bytes of ${name}`),
  );
  const entries = [
    stored_event(rig.objects, 'src-default', calendar_event('e-1')),
    stored_event(rig.objects, 'src-default', calendar_event('e-2'), files),
    stored_event(rig.objects, 'src-default', calendar_event('e-3')),
  ];
  save_snapshot(rig.manifests, entries);
  const failures = new Map<string, () => Error>();
  const ctx = await rig.tenant_factory.create_readonly(TENANT);
  const read = ctx.storage.get.bind(ctx.storage);
  ctx.storage.get = async (key): Promise<Buffer> => {
    const failure = failures.get(key);
    if (failure) throw failure();
    return read(key);
  };
  return {
    ...rig,
    leases,
    failures,
    event_key: entries[1]!.storage_key,
    file_key: files[1]!.storage_key,
    created: () => rig.calls.created_events.map((event) => event.payload['subject']),
    /** The events created so far, as the next run's listing returns them. */
    list_created: (): GraphEventPayload[] =>
      rig.calls.created_events.map((event) =>
        calendar_event(event.event_id, {
          iCalUId: `target-${event.event_id}`,
          singleValueExtendedProperties: event.payload['singleValueExtendedProperties'],
        }),
      ),
    restore: (options: Partial<CalendarRestoreOptions> = {}): Promise<CalendarRestoreResult> =>
      rig.service.restore_calendar(TENANT, MAILBOX, { snapshot_id: SNAPSHOT, ...options }),
  };
}

describe('calendar restore when storage fails (issue #1230)', () => {
  it.each(['event_key', 'file_key'] as const)('stops at the read of the %s', async (which) => {
    const h = await harness();
    h.failures.set(h[which], () => UNREACHABLE);

    await expect(h.restore()).rejects.toBe(UNREACHABLE);

    expect(h.created()).toEqual(['Event e-1']);
    expect(warnings).toContain(
      'Calendar restore stopped after 1 event(s) restored: the backup storage could not be read.',
    );
    expect(h.leases.held()).toBe(0);
  });

  it('restores the event that was cut short on a rerun, without a duplicate', async () => {
    const h = await harness();
    h.failures.set(h.file_key, () => UNREACHABLE);
    await h.restore().catch(() => undefined);
    h.script.target_events['cal-default'] = h.list_created();
    h.failures.clear();

    const rerun = await h.restore();

    expect(rerun).toMatchObject({ events_restored: 2, events_skipped: 1, errors: [] });
    expect(h.created()).toEqual(['Event e-1', 'Event e-2', 'Event e-3']);
    expect(h.calls.uploads).toHaveLength(2);
    expect(h.calls.deleted_events).toEqual([]);
  });

  it('leaves an event an earlier run did not finish in place until its files can be read', async () => {
    const h = await harness();
    h.script.target_events['cal-default'] = [
      calendar_event('t-2', {
        iCalUId: 'target-t-2',
        singleValueExtendedProperties: [{ id: PENDING_TAG_ID, value: 'e-2' }],
      }),
    ];
    h.failures.set(h.file_key, () => UNREACHABLE);

    await expect(h.restore()).rejects.toBe(UNREACHABLE);

    expect(h.calls.deleted_events).toEqual([]);
  });

  it('names storage when the connection breaks while a file is read', async () => {
    const h = await harness();
    h.failures.set(h.file_key, dropped_connection);

    await expect(h.restore()).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('ends on a storage 403 with the S3 error, not with a missing Graph grant', async () => {
    const h = await harness();
    const refused = Object.assign(new Error('Access Denied'), {
      name: 'AccessDenied',
      $metadata: { httpStatusCode: 403 },
    });
    h.failures.set(h.event_key, () => refused);

    await expect(h.restore()).rejects.toBe(refused);
  });

  it('reports Ctrl+C during a read as an interrupt', async () => {
    const h = await harness();
    const controller = new AbortController();
    h.failures.set(h.file_key, () => {
      controller.abort(new Error('Run interrupted by Ctrl+C'));
      return UNREACHABLE;
    });

    const result = await h.restore({ abort_signal: controller.signal });

    expect(result).toMatchObject({ interrupted: true, events_restored: 1, errors: [] });
    expect(h.created()).toEqual(['Event e-1']);
  });
});

describe('calendar restore of a damaged object, and of a failing Graph', () => {
  it('restores the event without the file that is damaged, and the other events', async () => {
    const h = await harness();
    h.objects[h.file_key] = Buffer.from('other bytes');

    const result = await h.restore();

    expect(result.events_restored).toBe(3);
    expect(result.errors).toEqual([
      'Event "Event e-2" (e-2) restored, but attachment "notes.pdf" not restored: ' +
        'Attachment failed its checksum',
    ]);
    expect(h.calls.uploads.map((upload) => upload.attachment.name)).toEqual(['agenda.pdf']);
  });

  it('fails only the event whose object is missing', async () => {
    const h = await harness();
    h.failures.set(h.event_key, () =>
      Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }),
    );

    const result = await h.restore();

    expect(result.events_restored).toBe(2);
    expect(result.errors).toEqual([
      'Event "Event e-2" (e-2) failed to restore: The specified key does not exist.',
    ]);
  });

  it('fails only the attachment whose upload Graph dropped', async () => {
    const h = await harness();
    h.script.hooks = {
      upload_attachment: (file) => (file.name === 'agenda.pdf' ? dropped_connection() : undefined),
    };

    const result = await h.restore();

    expect(result.events_restored).toBe(3);
    expect(result.errors).toHaveLength(1);
  });
});
