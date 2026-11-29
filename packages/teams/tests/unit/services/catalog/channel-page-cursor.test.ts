import { describe, expect, it } from 'vitest';
import { ConfigError } from '@wisecom/atlas-types';
import {
  compare_root_ids,
  encode_cursor,
  page_window,
  select_page,
} from '@/services/catalog/channel-page-cursor';

describe('compare_root_ids', () => {
  it('orders Teams millisecond IDs as numbers and anything else as text', () => {
    const ids = ['1700000000000', '999999999999', '1700000000001', 'b', 'a'];
    expect([...ids].sort(compare_root_ids)).toEqual([
      '999999999999',
      '1700000000000',
      '1700000000001',
      'a',
      'b',
    ]);
  });
});

describe('page_window', () => {
  it('defaults to 50 threads from the start', () => {
    expect(page_window('s1', 'c1', {})).toEqual({ after: undefined, limit: 50 });
  });

  it('refuses a limit outside 1 to 200', () => {
    for (const limit of [0, 201, 1.5, Number.NaN]) {
      expect(() => page_window('s1', 'c1', { limit })).toThrow(ConfigError);
    }
  });

  it('reads back the root ID a cursor continues after', () => {
    const cursor = encode_cursor('s1', 'c1', '1700000000000');
    expect(page_window('s1', 'c1', { cursor, limit: 10 })).toEqual({
      after: '1700000000000',
      limit: 10,
    });
  });

  it('refuses a cursor from another channel or snapshot, and one it did not issue', () => {
    const cursor = encode_cursor('s1', 'c1', '1');
    expect(() => page_window('s1', 'c2', { cursor })).toThrow(/another snapshot or channel/);
    expect(() => page_window('s2', 'c1', { cursor })).toThrow(/another snapshot or channel/);
    expect(() => page_window('s1', 'c1', { cursor: 'not-a-cursor' })).toThrow(ConfigError);
  });
});

describe('select_page', () => {
  it('walks every ID exactly once, in order, whatever the page size', () => {
    const ids = Array.from({ length: 23 }, (_, index) => String(1_700_000_000_000 + index * 7));
    const shuffled = [...ids].reverse();
    for (const limit of [1, 5, 23, 50]) {
      const seen: string[] = [];
      let after: string | undefined;
      for (;;) {
        const { page, has_more } = select_page(shuffled, { after, limit });
        seen.push(...page);
        if (!has_more) break;
        after = page.at(-1);
      }
      expect(seen).toEqual(ids);
    }
  });

  it('returns an empty last page for a cursor past the end', () => {
    expect(select_page(['1', '2'], { after: '9', limit: 5 })).toEqual({
      page: [],
      has_more: false,
    });
  });
});
