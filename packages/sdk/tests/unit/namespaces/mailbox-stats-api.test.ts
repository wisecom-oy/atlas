import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  CALENDAR_STATS_USE_CASE_TOKEN,
  CONTACTS_STATS_USE_CASE_TOKEN,
  UnreadableObjectsError,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';

const TENANT_ID = 'tenant-1';
const OBJECT_ID = '00000000-0000-0000-0000-00000000abcd';
const EMAIL = 'john.doe@example.com';

/** A container whose stats port is `stats_port`, with an identity resolver that records lookups. */
function container_with(token: symbol, stats_port: object) {
  const identity = { resolve_user: vi.fn(async () => ({ object_id: OBJECT_ID, email: EMAIL })) };
  const any_port = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : vi.fn()) });
  const container = {
    get: (requested: symbol) => {
      if (requested === token) return stats_port;
      if (requested === USER_IDENTITY_RESOLVER_TOKEN) return identity;
      return any_port;
    },
  } as unknown as Container;
  return { container, identity };
}

const HISTORY = {
  owner_id: OBJECT_ID,
  snapshot_count: 2,
  first_backup_at: '2026-04-01T00:00:00.000Z',
  latest_backup_at: '2026-05-02T00:00:00.000Z',
  latest_snapshot_id: 'snap-2',
  aggregation_us: 120,
};

const WORKLOADS = [
  {
    name: 'calendar',
    token: CALENDAR_STATS_USE_CASE_TOKEN,
    method: 'get_calendar_stats',
    result: {
      ...HISTORY,
      total_events: 3,
      total_size_bytes: 350,
      attachment_count: 1,
      attachment_size_bytes: 50,
      calendars: [
        {
          calendar_id: 'cal-default',
          calendar_name: 'Calendar',
          event_count: 3,
          total_size_bytes: 350,
          attachment_count: 1,
          attachment_size_bytes: 50,
        },
      ],
      monthly_breakdown: [{ month: '2026-05', snapshot_count: 2, event_count: 3, size_bytes: 350 }],
    },
    expected: { totalEvents: 3, attachmentSizeBytes: 50 },
    get: (c: Container, mailbox: string) => create_calendar_api(TENANT_ID, c).getStats(mailbox),
  },
  {
    name: 'contacts',
    token: CONTACTS_STATS_USE_CASE_TOKEN,
    method: 'get_contacts_stats',
    result: {
      ...HISTORY,
      total_contacts: 2,
      total_size_bytes: 240,
      photo_count: 1,
      photo_size_bytes: 40,
      folders: [
        {
          folder_id: 'f-default',
          folder_name: 'Contacts',
          contact_count: 2,
          total_size_bytes: 240,
          photo_count: 1,
          photo_size_bytes: 40,
        },
      ],
      monthly_breakdown: [
        { month: '2026-05', snapshot_count: 2, contact_count: 2, size_bytes: 240 },
      ],
    },
    expected: { totalContacts: 2, photoSizeBytes: 40 },
    get: (c: Container, mailbox: string) => create_contacts_api(TENANT_ID, c).getStats(mailbox),
  },
] as const;

describe.each(WORKLOADS)('$name.getStats()', ({ token, method, result, expected, get }) => {
  it('resolves the address for stored backups, delegates and camelizes the result', async () => {
    const read = vi.fn().mockResolvedValue(result);
    const { container, identity } = container_with(token, { [method]: read });

    const stats = await get(container, EMAIL);

    expect(identity.resolve_user).toHaveBeenCalledWith(TENANT_ID, EMAIL, {
      purpose: 'stored_backups',
    });
    expect(read).toHaveBeenCalledWith(TENANT_ID, OBJECT_ID);
    expect(stats).toMatchObject({
      ownerId: OBJECT_ID,
      snapshotCount: 2,
      firstBackupAt: '2026-04-01T00:00:00.000Z',
      latestBackupAt: '2026-05-02T00:00:00.000Z',
      latestSnapshotId: 'snap-2',
      aggregationUs: 120,
      ...expected,
    });
    expect(JSON.stringify(stats)).not.toMatch(/"[a-z]+_[a-z_]+":/);
  });

  it('passes an object id through without an address lookup', async () => {
    const read = vi.fn().mockResolvedValue(result);
    const { container, identity } = container_with(token, { [method]: read });

    await get(container, OBJECT_ID);

    expect(identity.resolve_user).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledWith(TENANT_ID, OBJECT_ID);
  });

  it('rejects with the UnreadableObjectsError the use case raises', async () => {
    const damaged = new UnreadableObjectsError('The manifest does not decrypt', ['key-1']);
    const read = vi.fn().mockRejectedValue(damaged);
    const { container } = container_with(token, { [method]: read });

    await expect(get(container, OBJECT_ID)).rejects.toBe(damaged);
  });
});
