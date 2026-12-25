import { describe, expect, it } from 'vitest';
import { drain_in_pages } from '@/services/shared/snapshot-manifests/item-pages';

describe('drain_in_pages', () => {
  it('yields every item in order, with the rest on the last page', () => {
    expect([...drain_in_pages([1, 2, 3, 4, 5], 2)]).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('yields no page for no items', () => {
    expect([...drain_in_pages([], 2)]).toEqual([]);
  });

  it('lets go of each page before the next one is asked for (issue #1169)', () => {
    const items = [1, 2, 3, 4, 5];
    const pages = drain_in_pages(items, 2);

    pages.next();
    expect(items).toHaveLength(3);
    pages.next();
    expect(items).toHaveLength(1);
  });
});
