import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  CALENDAR_CATALOG_USE_CASE_TOKEN,
  CONTACTS_CATALOG_USE_CASE_TOKEN,
  TEAMS_CATALOG_USE_CASE_TOKEN,
  UnreadableObjectsError,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';
import { create_teams_api } from '@/namespaces/teams-api.factory';

const TENANT_ID = 'tenant-1';
const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const TEAM = 'a1b2c3d4-e5f6-4789-8abc-0123456789ab';

/** A container whose catalog port for `token` is `catalog`, and whose other ports do nothing. */
function container_with(token: symbol, catalog: Record<string, unknown>): Container {
  const any_port = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : vi.fn()) });
  return {
    get: (requested: symbol) => {
      if (requested === token) return catalog;
      if (requested === USER_IDENTITY_RESOLVER_TOKEN) return { resolve_user: vi.fn() };
      return any_port;
    },
  } as unknown as Container;
}

describe('stored item reads', () => {
  it('contacts.readContact camelizes the result but leaves the Graph contact as stored', async () => {
    const contact = { id: 'c1', yomi_surname: 'vendor field' };
    const read_contact = vi.fn().mockResolvedValue({
      snapshot_id: 's1',
      contact_id: 'c1',
      folder_path: [],
      has_photo: false,
      contact,
    });
    const api = create_contacts_api(
      TENANT_ID,
      container_with(CONTACTS_CATALOG_USE_CASE_TOKEN, { read_contact }),
    );

    const result = await api.readContact(MAILBOX, 's1', 'c1');

    expect(read_contact).toHaveBeenCalledWith(TENANT_ID, MAILBOX, 's1', 'c1');
    expect(result).toEqual({
      snapshotId: 's1',
      contactId: 'c1',
      folderPath: [],
      hasPhoto: false,
      contact,
    });
  });

  it('calendar.readEventAttachment hands back the bytes untouched', async () => {
    const content = Buffer.from('PDF bytes');
    const read_event_attachment = vi
      .fn()
      .mockResolvedValue({ attachment_id: 'a1', is_inline: false, content });
    const api = create_calendar_api(
      TENANT_ID,
      container_with(CALENDAR_CATALOG_USE_CASE_TOKEN, { read_event_attachment }),
    );

    const result = await api.readEventAttachment(MAILBOX, 's1', 'e1', 'a1');

    expect(read_event_attachment).toHaveBeenCalledWith(TENANT_ID, MAILBOX, 's1', 'e1', 'a1');
    expect(result).toEqual({ attachmentId: 'a1', isInline: false, content });
  });

  it('teams.getSnapshot reads one index, not the listing, and camelizes it (#1098)', async () => {
    const created_at = new Date('2026-05-01T08:00:00Z');
    const get_teams_snapshot = vi.fn().mockResolvedValue({
      team_id: TEAM,
      snapshot_id: 's1',
      created_at,
      incomplete_channel_ids: ['c2'],
      channels: [{ channel_id: 'c1', thread_count: 3 }],
    });
    const list_teams_snapshots = vi.fn();
    const api = create_teams_api(
      TENANT_ID,
      container_with(TEAMS_CATALOG_USE_CASE_TOKEN, { get_teams_snapshot, list_teams_snapshots }),
    );

    const snapshot = await api.getSnapshot(TEAM, 's1');

    expect(get_teams_snapshot).toHaveBeenCalledWith(TENANT_ID, TEAM, 's1');
    expect(list_teams_snapshots).not.toHaveBeenCalled();
    expect(snapshot).toEqual({
      teamId: TEAM,
      snapshotId: 's1',
      createdAt: created_at,
      incompleteChannelIds: ['c2'],
      channels: [{ channelId: 'c1', threadCount: 3 }],
    });
  });

  it('teams.readChannel passes the page options and camelizes a partial page on damage', async () => {
    const message = { id: 'm1', '@odata.etag': 'x', some_vendor_field: 1 };
    const page = {
      snapshot_id: 's1',
      channel_id: 'c1',
      threads: [
        {
          root_id: 'm1',
          root: { id: 'm1', kept_version: false, message, hosted: [], hosted_missing: [] },
          replies: [],
        },
      ],
      next_cursor: 'next',
    };
    const read_channel_page = vi
      .fn()
      .mockRejectedValue(
        new UnreadableObjectsError('damaged', ['msg/2'], { partial_result: page }),
      );
    const api = create_teams_api(
      TENANT_ID,
      container_with(TEAMS_CATALOG_USE_CASE_TOKEN, { read_channel_page }),
    );

    const err = await api
      .readChannel(TEAM, 's1', 'c1', { cursor: 'abc', limit: 10 })
      .catch((reason: unknown) => reason);

    expect(read_channel_page).toHaveBeenCalledWith(TENANT_ID, TEAM, 's1', 'c1', {
      cursor: 'abc',
      limit: 10,
    });
    expect(err).toBeInstanceOf(UnreadableObjectsError);
    expect((err as UnreadableObjectsError).partial_result).toEqual({
      snapshotId: 's1',
      channelId: 'c1',
      threads: [
        {
          rootId: 'm1',
          root: { id: 'm1', keptVersion: false, message, hosted: [], hostedMissing: [] },
          replies: [],
        },
      ],
      nextCursor: 'next',
    });
  });
});
