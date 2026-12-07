import { describe, expect, it, vi } from 'vitest';
import { DeltaPageLookahead } from '@/services/backup/delta-page-lookahead';
import { deferred, settle_pending_work, type Deferred } from './concurrent-capture.fixtures';

/**
 * Issue #796. The connector reads the next delta page only once its page callback returns, so a
 * callback that stored its page first kept Graph idle for the whole page. The lookahead returns as
 * soon as the page before is stored, which lets the next read overlap this page's storing.
 */

/** Pages whose storing the test finishes by hand. */
function held_pages(): {
  readonly store_page: ReturnType<typeof vi.fn<(page: string) => Promise<boolean>>>;
  readonly storing: Map<string, Deferred<boolean>>;
} {
  const storing = new Map<string, Deferred<boolean>>();
  const store_page = vi.fn((page: string) => {
    const stored = deferred<boolean>();
    storing.set(page, stored);
    return stored.promise;
  });
  return { store_page, storing };
}

describe('DeltaPageLookahead', () => {
  it('hands a page over without waiting for it to be stored', async () => {
    const { store_page, storing } = held_pages();
    const lookahead = new DeltaPageLookahead(store_page);

    await expect(lookahead.hand_over('page-1')).resolves.toBe(true);

    expect(store_page).toHaveBeenCalledWith('page-1');
    storing.get('page-1')!.resolve(true);
    await expect(lookahead.drain()).resolves.toBe(true);
  });

  it('starts a page only once the page before it is stored', async () => {
    const { store_page, storing } = held_pages();
    const lookahead = new DeltaPageLookahead(store_page);
    await lookahead.hand_over('page-1');

    let handed_over = false;
    const second = lookahead.hand_over('page-2').then(() => (handed_over = true));
    await settle_pending_work();
    expect(handed_over).toBe(false);
    expect(store_page).toHaveBeenCalledTimes(1);

    storing.get('page-1')!.resolve(true);
    await second;
    expect(store_page).toHaveBeenLastCalledWith('page-2');
  });

  it('stops the paging, and stores nothing more, once a page was cut short', async () => {
    const { store_page, storing } = held_pages();
    const lookahead = new DeltaPageLookahead(store_page);
    await lookahead.hand_over('page-1');
    storing.get('page-1')!.resolve(false);

    await expect(lookahead.hand_over('page-2')).resolves.toBe(false);
    await expect(lookahead.hand_over('page-3')).resolves.toBe(false);

    expect(store_page).toHaveBeenCalledTimes(1);
    await expect(lookahead.drain()).resolves.toBe(false);
  });

  it('drains true when no page was handed over', async () => {
    const lookahead = new DeltaPageLookahead(vi.fn());

    await expect(lookahead.drain()).resolves.toBe(true);
    await expect(lookahead.settle()).resolves.toBeUndefined();
  });

  it('rejects the next hand-over and the drain with the failure of the page being stored', async () => {
    const { store_page, storing } = held_pages();
    const lookahead = new DeltaPageLookahead(store_page);
    const failure = new Error('storage refused the write');
    await lookahead.hand_over('page-1');
    storing.get('page-1')!.reject(failure);

    await expect(lookahead.hand_over('page-2')).rejects.toBe(failure);
    await expect(lookahead.drain()).rejects.toBe(failure);
    await expect(lookahead.settle()).resolves.toBe(failure);
    expect(store_page).toHaveBeenCalledTimes(1);
  });

  it('settles only once the page being stored has finished', async () => {
    const { store_page, storing } = held_pages();
    const lookahead = new DeltaPageLookahead(store_page);
    await lookahead.hand_over('page-1');

    let settled = false;
    const settling = lookahead.settle().finally(() => (settled = true));
    await settle_pending_work();
    expect(settled).toBe(false);

    storing.get('page-1')!.resolve(true);
    await expect(settling).resolves.toBeUndefined();
  });
});
