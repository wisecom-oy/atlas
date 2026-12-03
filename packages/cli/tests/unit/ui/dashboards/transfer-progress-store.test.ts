import { describe, expect, it, vi } from 'vitest';
import { TransferProgressStore } from '@/ui/dashboards/transfer-progress-store';

const FOLDERS = [
  { name: 'Inbox', total_items: 10 },
  { name: 'Sent', total_items: 5 },
  { name: 'Archive', total_items: 2 },
];

describe('TransferProgressStore', () => {
  it('interrupts only the pending and active rows, after the finished ones', () => {
    const store = new TransferProgressStore(FOLDERS);

    store.mark_done(0, 10, 1);
    store.mark_active(1);
    store.mark_all_pending_interrupted();

    const state = store.get_snapshot();
    expect(state.rows.map((row) => row.status)).toEqual(['done', 'interrupted', 'interrupted']);
    expect(state.completed_order).toEqual([0, 1, 2]);
  });

  it('records the error message and completion order of a failed row', () => {
    const store = new TransferProgressStore(FOLDERS);

    store.mark_error(2, 'Graph 503');
    store.mark_all_pending_interrupted();

    const state = store.get_snapshot();
    expect(state.rows[2]).toMatchObject({ status: 'error', error_message: 'Graph 503' });
    expect(state.rows[0]?.status).toBe('interrupted');
    expect(state.completed_order).toEqual([2, 0, 1]);
  });

  it('defaults a missing integrity failure count to zero', () => {
    const store = new TransferProgressStore(FOLDERS);

    store.update_active(0, { transferred: 4, attachments: 1, rate: 2, eta_seconds: 3 });

    expect(store.get_snapshot().rows[0]).toMatchObject({
      transferred: 4,
      attachments: 1,
      integrity_fail: 0,
      rate: 2,
      eta_seconds: 3,
    });
  });

  it('leaves the state alone for an index that names no row, but still notifies', () => {
    const store = new TransferProgressStore(FOLDERS);
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.get_snapshot().rows;

    store.mark_active(9);
    store.mark_done(9, 1, 0);
    store.mark_error(9, 'lost');

    expect(store.get_snapshot().rows).toEqual(before);
    expect(store.get_snapshot().completed_order).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('keeps the running totals when finish is given no actual total', () => {
    const store = new TransferProgressStore(FOLDERS);

    store.update_total(7, 17, 1.5, 6);
    store.show_finalizing();
    store.finish();

    expect(store.get_snapshot()).toMatchObject({
      global_processed: 7,
      global_total: 17,
      finalizing: false,
    });
  });
});
