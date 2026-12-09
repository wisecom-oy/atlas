import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  CALENDAR_SAVE_USE_CASE_TOKEN,
  CONTACTS_SAVE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';

const TENANT_ID = 'tenant-1';
const OBJECT_ID = '00000000-0000-0000-0000-00000000abcd';

/** A container whose save port is `save_snapshot`, and whose other ports do nothing. */
function container_with(token: symbol, save_snapshot: ReturnType<typeof vi.fn>): Container {
  const identity = { resolve_user: vi.fn() };
  const any_port = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : vi.fn()) });
  return {
    get: (requested: symbol) => {
      if (requested === token) return { save_snapshot };
      if (requested === USER_IDENTITY_RESOLVER_TOKEN) return identity;
      return any_port;
    },
  } as unknown as Container;
}

const WORKLOADS = [
  {
    name: 'contacts',
    token: CONTACTS_SAVE_USE_CASE_TOKEN,
    save: (c: Container, options: unknown) =>
      create_contacts_api(TENANT_ID, c).save(OBJECT_ID, options as never),
  },
  {
    name: 'calendar',
    token: CALENDAR_SAVE_USE_CASE_TOKEN,
    save: (c: Container, options: unknown) =>
      create_calendar_api(TENANT_ID, c).save(OBJECT_ID, options as never),
  },
] as const;

describe.each(WORKLOADS)('$name.save()', ({ name, token, save }) => {
  it('passes the snapshot, the stream and cancellation to the service and camelizes the result', async () => {
    const save_snapshot = vi.fn().mockResolvedValue({ snapshot_id: 's1', total_bytes: 10 });
    const sink = new PassThrough();
    const controller = new AbortController();

    const result = await save(container_with(token, save_snapshot), {
      snapshotId: 's1',
      output: sink,
      signal: controller.signal,
    });

    expect(save_snapshot).toHaveBeenCalledWith(
      TENANT_ID,
      OBJECT_ID,
      expect.objectContaining({ snapshot_id: 's1', output: sink }),
    );
    const options = save_snapshot.mock.calls[0]?.[2] as { should_interrupt: () => boolean };
    controller.abort();
    expect(options.should_interrupt()).toBe(true);
    expect(result).toEqual({ snapshotId: 's1', totalBytes: 10 });
  });

  it('rejects a call without a snapshot before touching the service', async () => {
    const save_snapshot = vi.fn();

    await expect(save(container_with(token, save_snapshot), undefined)).rejects.toThrow(
      new TypeError(`${name}.save() requires an options object with a snapshotId`),
    );
    expect(save_snapshot).not.toHaveBeenCalled();
  });
});
