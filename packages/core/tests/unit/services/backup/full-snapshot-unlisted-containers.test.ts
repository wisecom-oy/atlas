import { describe, expect, it, vi } from 'vitest';
import { AuthError } from '@wisecom/atlas-types';
import {
  confirm_unlisted_containers,
  merge_kept_entries,
  unlisted_container_ids,
  type UnlistedContainerCheck,
} from '@/services/backup/full-snapshot-unlisted-containers';

interface Entry {
  readonly id: string;
  readonly container: string;
}

interface Container {
  readonly id: string;
  readonly display_name: string;
}

const KEYS = { id_of: (e: Entry) => e.id, container_of: (e: Entry) => e.container };
const PREVIOUS: Entry[] = [
  { id: 'e-1', container: 'c-default' },
  { id: 'e-2', container: 'c-work' },
  { id: 'e-3', container: 'c-work' },
  { id: 'e-4', container: 'c-team' },
];
const DEFAULT: Container = { id: 'c-default', display_name: 'Calendar' };

function check(
  find: UnlistedContainerCheck<Entry, Container>['find'],
): UnlistedContainerCheck<Entry, Container> {
  return {
    tenant_id: 'tenant-1',
    mailbox_id: 'mailbox-1',
    names: { workload: 'calendar', container_label: 'Calendar', item_noun: 'event' },
    entry_keys: KEYS,
    previous_entries: PREVIOUS,
    find,
  };
}

describe('unlisted_container_ids (#1075)', () => {
  it('names each previous container the listing left out once, in entry order', () => {
    expect(unlisted_container_ids(KEYS, PREVIOUS, [DEFAULT])).toEqual(['c-work', 'c-team']);
  });
});

describe('confirm_unlisted_containers (#1075)', () => {
  it('believes the listing when the workload reads no container directly', async () => {
    await expect(confirm_unlisted_containers(check(undefined), [DEFAULT])).resolves.toEqual({
      containers: [DEFAULT],
      warnings: [],
      kept_entries: [],
      kept_container_ids: [],
      errors: [],
    });
  });

  it('adds the containers that still exist with a warning, and leaves out confirmed ones', async () => {
    const find = vi.fn(async (_t: string, _m: string, id: string) =>
      id === 'c-work' ? { id, display_name: 'Work' } : undefined,
    );

    const confirmed = await confirm_unlisted_containers(check(find), [DEFAULT]);

    expect(find.mock.calls).toEqual([
      ['tenant-1', 'mailbox-1', 'c-work'],
      ['tenant-1', 'mailbox-1', 'c-team'],
    ]);
    expect(confirmed.containers.map((c) => c.id)).toEqual(['c-default', 'c-work']);
    expect(confirmed.warnings).toEqual([
      "Calendar Work was missing from Microsoft Graph's listing, but a direct read found it",
    ]);
  });

  it('keeps the entries of a container whose read failed, with an error line', async () => {
    const find = vi.fn(async (_t: string, _m: string, id: string) => {
      if (id === 'c-work') throw new Error('Graph kept answering 400');
      return undefined;
    });

    const confirmed = await confirm_unlisted_containers(check(find), [DEFAULT]);

    expect(confirmed.containers).toEqual([DEFAULT]);
    expect(confirmed.kept_entries.map((e) => e.id)).toEqual(['e-2', 'e-3']);
    expect(confirmed.kept_container_ids).toEqual(['c-work']);
    expect(confirmed.errors).toEqual([
      "Calendar c-work was missing from Microsoft Graph's listing and a direct read failed, " +
        'so its previous events were kept: Graph kept answering 400',
    ]);
  });

  it('passes an auth failure on, so the run stops as it does for a listed container', async () => {
    const failure = new AuthError('Access denied');
    const find = vi.fn(async () => {
      throw failure;
    });

    await expect(confirm_unlisted_containers(check(find), [DEFAULT])).rejects.toBe(failure);
  });
});

describe('merge_kept_entries (#1075)', () => {
  it('adds kept entries the synced containers do not already hold', () => {
    const synced: Entry[] = [{ id: 'e-2', container: 'c-default' }];
    const kept: Entry[] = [
      { id: 'e-2', container: 'c-work' },
      { id: 'e-3', container: 'c-work' },
    ];

    expect(merge_kept_entries(KEYS, synced, kept)).toEqual([
      { id: 'e-2', container: 'c-default' },
      { id: 'e-3', container: 'c-work' },
    ]);
  });
});
