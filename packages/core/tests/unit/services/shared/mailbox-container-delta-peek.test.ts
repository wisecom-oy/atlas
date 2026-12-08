import { describe, expect, it, vi } from 'vitest';
import { AuthError, MailboxNotLicensedError, ThrottledError } from '@wisecom/atlas-types';
import {
  peek_delta_containers,
  resumable_container_links,
  summarize_delta_peeks,
  type DeltaPeekChanges,
} from '@/services/shared/mailbox-container-delta-peek';

const CONTAINERS = [
  { id: 'c-1', name: 'Calendar' },
  { id: 'c-2', name: 'Work' },
];

function changes(upserted: number, removed: number): DeltaPeekChanges {
  return {
    upserted: Array.from({ length: upserted }, (_, i) => ({ id: `new-${i}` })),
    removed_ids: Array.from({ length: removed }, (_, i) => `gone-${i}`),
  };
}

describe('resumable_container_links', () => {
  const links = { 'c-1': 'link-1' };
  const head = (snapshot_id: string | undefined, unreadable_keys: string[] = []) => ({
    manifest: snapshot_id === undefined ? undefined : { snapshot_id },
    unreadable_keys,
  });

  it('resumes the links of a cursor bound to the readable head', () => {
    expect(resumable_container_links(links, 'snap-2', head('snap-2'))).toEqual(links);
  });

  it('keeps a cursor written before the binding while a head exists', () => {
    expect(resumable_container_links(links, undefined, head('snap-1'))).toEqual(links);
  });

  it('drops the links of a cursor that outlived its snapshot (#704)', () => {
    expect(resumable_container_links(links, 'snap-2', head('snap-1'))).toEqual({});
  });

  it('drops every link when no manifest exists, as for a mailbox never backed up', () => {
    expect(resumable_container_links(undefined, undefined, head(undefined))).toEqual({});
    expect(resumable_container_links(links, 'snap-1', head(undefined))).toEqual({});
  });

  it('drops every link while a newer manifest is unreadable, since the backup reads in full (#631)', () => {
    expect(resumable_container_links(links, 'snap-2', head('snap-2', ['k']))).toEqual({});
  });
});

describe('peek_delta_containers', () => {
  it('counts each container from its own link and reports it as backed up', async () => {
    const fetch_delta = vi.fn(async (id: string) => (id === 'c-1' ? changes(2, 1) : changes(0, 0)));

    const rows = await peek_delta_containers({
      containers: CONTAINERS,
      delta_link_by_id: { 'c-1': 'link-1', 'c-2': 'link-2' },
      fetch_delta,
      item_label: 'calendar',
    });

    expect(fetch_delta.mock.calls).toEqual([
      ['c-1', 'link-1'],
      ['c-2', 'link-2'],
    ]);
    expect(rows).toEqual([
      {
        id: 'c-1',
        name: 'Calendar',
        has_backup: true,
        pending_new: 2,
        pending_removed: 1,
        is_up_to_date: false,
      },
      {
        id: 'c-2',
        name: 'Work',
        has_backup: true,
        pending_new: 0,
        pending_removed: 0,
        is_up_to_date: true,
      },
    ]);
  });

  it('reads nothing for a container without a link and reports it as never backed up', async () => {
    const fetch_delta = vi.fn(async () => changes(5, 0));

    const rows = await peek_delta_containers({
      containers: CONTAINERS,
      delta_link_by_id: {},
      fetch_delta,
      item_label: 'calendar',
    });

    expect(fetch_delta).not.toHaveBeenCalled();
    expect(rows.map((row) => [row.has_backup, row.is_up_to_date, row.pending_new])).toEqual([
      [false, false, 0],
      [false, false, 0],
    ]);
  });

  it('records a transient failure on its row and still peeks the next container', async () => {
    const fetch_delta = vi.fn(async (id: string) => {
      if (id === 'c-1') throw new ThrottledError('retry budget exhausted');
      return changes(1, 0);
    });

    const rows = await peek_delta_containers({
      containers: CONTAINERS,
      delta_link_by_id: { 'c-1': 'link-1', 'c-2': 'link-2' },
      fetch_delta,
      item_label: 'contact folder',
    });

    expect(rows[0]).toMatchObject({
      has_backup: true,
      is_up_to_date: false,
      peek_error: 'ThrottledError: retry budget exhausted',
    });
    expect(rows[1]).toMatchObject({ pending_new: 1, is_up_to_date: false });
    expect(rows[1]?.peek_error).toBeUndefined();
  });

  it.each([
    ['an auth failure', new AuthError('Graph returned 403')],
    ['an unlicensed mailbox', new MailboxNotLicensedError('no Exchange Online licence')],
  ])('rethrows %s, which no other container can escape', async (_label, error) => {
    const fetch_delta = vi.fn(async () => {
      throw error;
    });

    await expect(
      peek_delta_containers({
        containers: CONTAINERS,
        delta_link_by_id: { 'c-1': 'link-1', 'c-2': 'link-2' },
        fetch_delta,
        item_label: 'calendar',
      }),
    ).rejects.toBe(error);
    expect(fetch_delta).toHaveBeenCalledTimes(1);
  });
});

describe('summarize_delta_peeks', () => {
  const row = (pending_new: number, pending_removed: number, is_up_to_date: boolean) => ({
    id: 'c',
    name: 'C',
    has_backup: true,
    pending_new,
    pending_removed,
    is_up_to_date,
  });

  it('totals new and removed changes across rows', () => {
    expect(summarize_delta_peeks([row(2, 1, false), row(0, 4, false)])).toEqual({
      is_up_to_date: false,
      total_pending_changes: 7,
    });
  });

  it('is up to date only when every row is', () => {
    expect(summarize_delta_peeks([row(0, 0, true), row(0, 0, true)]).is_up_to_date).toBe(true);
    expect(summarize_delta_peeks([row(0, 0, true), row(0, 0, false)]).is_up_to_date).toBe(false);
  });
});
