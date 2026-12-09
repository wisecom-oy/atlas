import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import { get_active_counter } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  CALENDAR_STATUS_USE_CASE_TOKEN,
  CONTACTS_STATUS_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';

const TENANT_ID = 'tenant-1';
const OBJECT_ID = '00000000-0000-0000-0000-00000000abcd';
const EMAIL = 'john.doe@example.com';

/** A container whose status port is `status_port`, and whose other ports do nothing. */
function container_with(token: symbol, status_port: object): Container {
  const identity = {
    resolve_user: vi.fn(async () => {
      get_active_counter()?.record('identity', 'resolve_user');
      return { object_id: OBJECT_ID, email: EMAIL };
    }),
  };
  const any_port = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : vi.fn()) });
  return {
    get: (requested: symbol) => {
      if (requested === token) return status_port;
      if (requested === USER_IDENTITY_RESOLVER_TOKEN) return identity;
      return any_port;
    },
  } as unknown as Container;
}

const LAST_BACKUP = new Date('2026-08-01T10:00:00Z');

const WORKLOADS = [
  {
    name: 'calendar',
    token: CALENDAR_STATUS_USE_CASE_TOKEN,
    method: 'check_calendar_status',
    result: {
      owner_id: OBJECT_ID,
      last_backup_at: LAST_BACKUP,
      last_snapshot_id: 'cal-snap-1',
      total_calendars: 1,
      calendars: [
        {
          calendar_id: 'cal-default',
          calendar_name: 'Calendar',
          has_backup: true,
          pending_new: 2,
          pending_removed: 1,
          pending_capped: true,
          checkpoint_expired: true,
          is_up_to_date: false,
        },
      ],
      is_up_to_date: false,
      total_pending_changes: 3,
      pending_capped: true,
    },
    check: (c: Container, mailbox: string) =>
      create_calendar_api(TENANT_ID, c).checkStatus(mailbox),
  },
  {
    name: 'contacts',
    token: CONTACTS_STATUS_USE_CASE_TOKEN,
    method: 'check_contacts_status',
    result: {
      owner_id: OBJECT_ID,
      last_backup_at: LAST_BACKUP,
      last_snapshot_id: 'ct-snap-1',
      total_folders: 1,
      folders: [
        {
          folder_id: 'f-default',
          folder_name: 'Contacts',
          has_backup: true,
          pending_new: 2,
          pending_removed: 1,
          pending_capped: true,
          checkpoint_expired: true,
          is_up_to_date: false,
        },
      ],
      is_up_to_date: false,
      total_pending_changes: 3,
      pending_capped: true,
    },
    check: (c: Container, mailbox: string) =>
      create_contacts_api(TENANT_ID, c).checkStatus(mailbox),
  },
] as const;

describe.each(WORKLOADS)('$name.checkStatus()', ({ token, method, result, check }) => {
  it('resolves the address, delegates to the status use case and camelizes the result', async () => {
    const peek = vi.fn().mockResolvedValue(result);

    const status = await check(container_with(token, { [method]: peek }), EMAIL);

    expect(peek).toHaveBeenCalledWith(TENANT_ID, OBJECT_ID);
    expect(status).toMatchObject({
      ownerId: OBJECT_ID,
      lastBackupAt: LAST_BACKUP,
      isUpToDate: false,
      totalPendingChanges: 3,
      pendingCapped: true,
    });
    const { graphCost: _cost, ...fields } = status;
    const json = JSON.stringify(fields);
    expect(json).not.toMatch(/"[a-z]+_[a-z_]+":/);
    expect(json).toContain('"pendingNew":2');
    expect(json).toContain('"pendingCapped":true');
    expect(json).toContain('"checkpointExpired":true');
  });

  it('reports the Graph cost of the run, address lookup included', async () => {
    const peek = vi.fn(async () => {
      get_active_counter()?.record('outlook', 'delta');
      return result;
    });

    const status = await check(container_with(token, { [method]: peek }), EMAIL);

    expect(status.graphCost?.requestsTotal).toBe(2);
  });

  it('passes an object id through without an address lookup', async () => {
    const peek = vi.fn().mockResolvedValue(result);

    const status = await check(container_with(token, { [method]: peek }), OBJECT_ID);

    expect(peek).toHaveBeenCalledWith(TENANT_ID, OBJECT_ID);
    expect(status.graphCost?.requestsTotal).toBe(0);
  });

  it('rejects with the use case error and does not swallow it', async () => {
    const peek = vi.fn().mockRejectedValue(new Error('Graph refused the peek'));

    await expect(check(container_with(token, { [method]: peek }), OBJECT_ID)).rejects.toThrow(
      'Graph refused the peek',
    );
  });
});
