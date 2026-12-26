import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  CALENDAR_REFERENCED_CONTENT_USE_CASE_TOKEN,
  CONTACTS_REFERENCED_CONTENT_USE_CASE_TOKEN,
  ONEDRIVE_REFERENCED_CONTENT_USE_CASE_TOKEN,
  OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN,
  SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN,
  TEAMS_REFERENCED_CONTENT_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type ReferencedContentQuery,
  type ReferencedContentResult,
} from '@wisecom/atlas-types';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';
import { create_onedrive_api } from '@/namespaces/onedrive/onedrive-api.factory';
import { create_outlook_api } from '@/namespaces/outlook/outlook-api.factory';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';
import { create_teams_api } from '@/namespaces/teams-api.factory';

/** Issue #1150: `findReferencedContent` on every workload namespace. */

const OWNER = 'eeeeeeee-0000-4000-8000-000000000005';
const SITE_IDS = '11111111-0000-4000-8000-000000000001,22222222-0000-4000-8000-000000000002';
const KEY = `data/${OWNER}/some_content_name`;

const WORKLOADS = [
  ['outlook', OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN, create_outlook_api],
  ['onedrive', ONEDRIVE_REFERENCED_CONTENT_USE_CASE_TOKEN, create_onedrive_api],
  ['sharepoint', SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN, create_sharepoint_api],
  ['contacts', CONTACTS_REFERENCED_CONTENT_USE_CASE_TOKEN, create_contacts_api],
  ['calendar', CALENDAR_REFERENCED_CONTENT_USE_CASE_TOKEN, create_calendar_api],
  ['teams', TEAMS_REFERENCED_CONTENT_USE_CASE_TOKEN, create_teams_api],
] as const;

const COMPLETE: ReferencedContentResult = {
  status: 'complete',
  referenced: [KEY],
  unreferenced: [`${KEY}_2`],
};

/** A container that answers `result` at `token` only; every other port just records its calls. */
function container_at(token: symbol, result: ReferencedContentResult = COMPLETE) {
  const find = vi.fn(
    async (_tenant: string, _owner: string, _query: ReferencedContentQuery) => result,
  );
  const resolve_user = vi.fn();
  const any_port = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : vi.fn()) });
  const container = {
    get: (asked: symbol) => {
      if (asked === token) return { find_referenced_content: find };
      return asked === USER_IDENTITY_RESOLVER_TOKEN ? { resolve_user } : any_port;
    },
  } as unknown as Container;
  return { container, find, resolve_user };
}

describe.each(WORKLOADS)('%s.findReferencedContent', (name, token, create_api) => {
  it('asks its own workload and leaves the storage keys as they are', async () => {
    const { container, find } = container_at(token);

    const result = await create_api('t', container).findReferencedContent(OWNER, {
      candidates: [KEY],
    });

    expect(find).toHaveBeenCalledWith('t', OWNER, { candidates: [KEY] });
    expect(result).toEqual(COMPLETE);
  });

  it('names the unreadable objects in camelCase', async () => {
    const { container } = container_at(token, {
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadable_keys: ['manifests/a_b/snap_1.json'],
    });

    expect(
      await create_api('t', container).findReferencedContent(OWNER, { candidates: [] }),
    ).toEqual({
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadableKeys: ['manifests/a_b/snap_1.json'],
    });
  });

  it.each([
    ['no options', undefined],
    ['no candidates', {}],
    ['a single key', { candidates: KEY }],
    ['a candidate that is not a string', { candidates: [KEY, undefined] }],
  ])('refuses %s before reading anything', async (_label, options) => {
    const { container, find } = container_at(token);

    await expect(
      create_api('t', container).findReferencedContent(OWNER, options as never),
    ).rejects.toThrow(new RegExp(`${name}\\.findReferencedContent requires candidates`));
    expect(find).not.toHaveBeenCalled();
  });
});

describe('findReferencedContent', () => {
  it('looks no address up, since a lookup asks Graph and may write to the bucket', async () => {
    const { container, find, resolve_user } = container_at(
      OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN,
    );

    await create_outlook_api('t', container).findReferencedContent('user@example.com', {
      candidates: [],
    });

    expect(resolve_user).not.toHaveBeenCalled();
    expect(find.mock.calls[0]?.[1]).toBe('user@example.com');
  });

  it('takes a composite SharePoint site id as the other site methods do', async () => {
    const { container, find } = container_at(SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN);

    await create_sharepoint_api('t', container).findReferencedContent(
      `contoso.sharepoint.com,${SITE_IDS}`,
      { candidates: [] },
    );

    expect(find.mock.calls[0]?.[1]).toBe(SITE_IDS);
  });

  it('passes the signal on, and a copy of the candidates', async () => {
    const { container, find } = container_at(TEAMS_REFERENCED_CONTENT_USE_CASE_TOKEN);
    const controller = new AbortController();
    const candidates = [KEY];

    await create_teams_api('t', container).findReferencedContent(OWNER, {
      candidates,
      signal: controller.signal,
    });

    const query = find.mock.calls[0]?.[2];
    candidates.push('added later');
    expect(query?.candidates).toEqual([KEY]);
    expect(query?.abort_signal).toBe(controller.signal);
    expect(query?.should_interrupt?.()).toBe(false);
    controller.abort();
    expect(query?.should_interrupt?.()).toBe(true);
  });
});
