import { describe, expect, it, vi } from 'vitest';
import { ListingIncompleteError } from '@wisecom/atlas-types';
import {
  assert_item_listing_complete,
  item_class_count_url,
} from '@/listing/graph-item-class-count';

const check = (
  listed_count: number,
  reported_count: number | undefined,
  class_count?: number | undefined,
) => {
  const read_class_count = vi.fn(async () => class_count);
  const done = assert_item_listing_complete({
    listing: 'contacts',
    listed_count,
    reported_count,
    read_class_count,
  });
  return { done, read_class_count };
};

describe('item_class_count_url', () => {
  it('counts the items of one message class and returns a single id', () => {
    expect(decodeURIComponent(item_class_count_url('/folder/contacts', 'IPM.Contact'))).toBe(
      "/folder/contacts?$select=id&$top=1&$filter=singleValueExtendedProperties/Any(ep: ep/id eq 'String 0x001A'" +
        " and startswith(ep/value,'IPM.Contact'))&$count=true",
    );
  });
});

describe('assert_item_listing_complete', () => {
  it.each([
    [3, 3],
    [4, 3],
    [0, 0],
    [3, undefined],
  ])('accepts %s listed of %s counted without a second request', async (listed, counted) => {
    const { done, read_class_count } = check(listed, counted);

    await expect(done).resolves.toBeUndefined();
    expect(read_class_count).not.toHaveBeenCalled();
  });

  it('accepts a shortfall the class count explains', async () => {
    await expect(check(4, 6, 4).done).resolves.toBeUndefined();
  });

  it('refuses a shortfall the class count confirms, naming the class count', async () => {
    const failure = await check(3, 6, 4).done.catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(ListingIncompleteError);
    expect(failure).toMatchObject({ listed_count: 3, reported_count: 4 });
  });

  it('refuses a shortfall when Graph reports no class count', async () => {
    await expect(check(3, 6, undefined).done).rejects.toMatchObject({ reported_count: 6 });
  });
});
