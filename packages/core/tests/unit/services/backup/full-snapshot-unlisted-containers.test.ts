import { describe, expect, it, vi } from 'vitest';
import {
  confirm_unlisted_containers,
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

  it('passes a failed read on, so the run stops before it writes', async () => {
    const failure = new Error('Graph unavailable');
    const find = vi.fn(async () => {
      throw failure;
    });

    await expect(confirm_unlisted_containers(check(find), [DEFAULT])).rejects.toBe(failure);
  });
});
