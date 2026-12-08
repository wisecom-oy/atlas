import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  OUTLOOK_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  TEAMS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type SnapshotPruneResult,
} from '@wisecom/atlas-types';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';
import { create_onedrive_api } from '@/namespaces/onedrive/onedrive-api.factory';
import { create_outlook_api } from '@/namespaces/outlook/outlook-api.factory';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';
import { create_teams_api } from '@/namespaces/teams-api.factory';
import { adapt_prune_options } from '@/operation-inputs/snapshot-prune-options';

const OWNER_ID = 'eeeeeeee-0000-4000-8000-000000000005';
const SITE_ID = '11111111-0000-4000-8000-000000000001,22222222-0000-4000-8000-000000000002';

const RESULT: SnapshotPruneResult = {
  deleted_objects: 3,
  deleted_manifests: 2,
  retained_objects: 0,
  retained_manifests: 0,
  failed_objects: 0,
  failed_manifests: 0,
  dry_run: false,
  before: new Date('2026-05-01T00:00:00Z'),
  baseline_snapshot_ids: ['s3'],
  removed_snapshot_ids: ['s1', 's2'],
  retained_manifest_keys: [],
  failed_manifest_keys: [],
  deleted_bytes: 30,
  interrupted: false,
};

/** A container whose prune use cases record their calls and whose other ports do nothing. */
function prune_container() {
  const prune = {
    prune_snapshots: vi.fn(async (_tenant: string, _owner: string, _options: unknown) => RESULT),
  };
  const resolve_user = vi.fn(async () => ({ object_id: OWNER_ID }));
  const tokens = new Set([
    OUTLOOK_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    TEAMS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  ]);
  const any_port = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : vi.fn()) });
  const container = {
    get: (token: symbol) => {
      if (tokens.has(token)) return prune;
      if (token === USER_IDENTITY_RESOLVER_TOKEN) return { resolve_user };
      return any_port;
    },
  } as unknown as Container;
  return { container, prune };
}

describe('pruneSnapshots', () => {
  it('passes the owner id and the cut-off through, and returns the result in camelCase', async () => {
    const { container, prune } = prune_container();

    const result = await create_outlook_api('t', container).pruneSnapshots(OWNER_ID, {
      before: '2026-05-01T00:00:00Z',
      dryRun: true,
    });

    expect(prune.prune_snapshots).toHaveBeenCalledWith('t', OWNER_ID, {
      before: new Date('2026-05-01T00:00:00Z'),
      dry_run: true,
    });
    expect(result.removedSnapshotIds).toEqual(['s1', 's2']);
    expect(result.baselineSnapshotIds).toEqual(['s3']);
    expect(result.deletedBytes).toBe(30);
  });

  it('is on the OneDrive and SharePoint APIs too', async () => {
    const { container, prune } = prune_container();
    const before = new Date('2026-05-01T00:00:00Z');

    await create_onedrive_api('t', container).pruneSnapshots(OWNER_ID, { before });
    await create_sharepoint_api('t', container).pruneSnapshots(SITE_ID, { before });

    expect(prune.prune_snapshots.mock.calls.map((call) => call[1])).toEqual([OWNER_ID, SITE_ID]);
  });

  it('is on the Contacts, Calendar and Teams APIs too (#988)', async () => {
    const { container, prune } = prune_container();
    const before = new Date('2026-05-01T00:00:00Z');
    const team_id = '00000000-0000-0000-0000-000000000042';

    await create_contacts_api('t', container).pruneSnapshots(OWNER_ID, { before, dryRun: true });
    await create_calendar_api('t', container).pruneSnapshots(OWNER_ID, { before });
    await create_teams_api('t', container).pruneSnapshots(team_id, { before });

    expect(prune.prune_snapshots.mock.calls.map((call) => call[1])).toEqual([
      OWNER_ID,
      OWNER_ID,
      team_id,
    ]);
    expect(prune.prune_snapshots.mock.calls[0]?.[2]).toEqual({ before, dry_run: true });
    await expect(
      create_teams_api('t', container).pruneSnapshots(team_id, {} as never),
    ).rejects.toThrow(/teams\.pruneSnapshots requires/);
  });

  it('turns a signal into the cancellation hooks the service polls', () => {
    const controller = new AbortController();
    const adapted = adapt_prune_options({ before: new Date(0), signal: controller.signal }, 'm');
    expect(adapted.should_interrupt?.()).toBe(false);
    controller.abort();
    expect(adapted.should_interrupt?.()).toBe(true);
    expect(adapted.abort_signal).toBe(controller.signal);
  });

  it.each([
    ['no options', undefined],
    ['no cut-off', {}],
    ['an unparseable cut-off', { before: 'last spring' }],
    ['a date string that is not ISO 8601', { before: 'Dec 1 2026' }],
    ['an empty string', { before: '' }],
    ['an invalid Date', { before: new Date(Number.NaN) }],
    ['a non-boolean dryRun', { before: new Date(0), dryRun: 'yes' }],
  ])('refuses %s before doing anything', async (_label, options) => {
    const { container, prune } = prune_container();
    await expect(
      create_outlook_api('t', container).pruneSnapshots(OWNER_ID, options as never),
    ).rejects.toThrow(/outlook\.pruneSnapshots requires/);
    expect(prune.prune_snapshots).not.toHaveBeenCalled();
  });
});

describe('pruneSnapshots before forms match the CLI --before (issue #1055)', () => {
  const NOW = new Date('2026-06-01T12:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['90d', '2026-03-03T12:00:00.000Z'],
    ['12w', '2026-03-09T12:00:00.000Z'],
    ['36h', '2026-05-31T00:00:00.000Z'],
    ['2026-03-01', '2026-03-01T00:00:00.000Z'],
    ['2026-03-01T08:30:00Z', '2026-03-01T08:30:00.000Z'],
  ])('reads %s as %s', (before, expected) => {
    expect(adapt_prune_options({ before }, 'm').before.toISOString()).toBe(expected);
  });

  it('keeps a Date as given, copied', () => {
    const before = new Date('2026-03-01T00:00:00Z');
    const adapted = adapt_prune_options({ before }, 'm');
    expect(adapted.before).toEqual(before);
    expect(adapted.before).not.toBe(before);
  });
});
