import { ListingIncompleteError } from '@wisecom/atlas-types';
import { assert_listing_complete, with_collection_count } from '@/listing/graph-counted-listing';

/** PidTagMessageClass, the property that tells a contact from a contact list or a stray message. */
const MESSAGE_CLASS_PROPERTY_ID = 'String 0x001A';

/** The outcome of one listing of a mailbox folder's items, before it is known to be complete. */
export interface ItemListing {
  /** What was listed, e.g. `contacts in the target folder`. */
  readonly listing: string;
  readonly listed_count: number;
  /** The latest `@odata.count` any page reported. */
  readonly reported_count: number | undefined;
  /** Reads the count of the items `item_class_count_url` selects. Called only on a shortfall. */
  readonly read_class_count: () => Promise<number | undefined>;
}

/**
 * The URL that counts a collection's items whose message class starts with `item_class`, such as
 * `IPM.Contact`. It returns one id; the count is in `@odata.count`.
 */
export function item_class_count_url(collection_url: string, item_class: string): string {
  const filter =
    `singleValueExtendedProperties/Any(ep: ep/id eq '${MESSAGE_CLASS_PROPERTY_ID}'` +
    ` and startswith(ep/value,'${item_class}'))`;
  return with_collection_count(
    `${collection_url}?$select=id&$top=1&$filter=${encodeURIComponent(filter)}`,
  );
}

/**
 * Throws `ListingIncompleteError` when a listing of a mailbox folder's items ended early.
 *
 * Exchange counts every item the folder holds, but lists only those of the collection's own type:
 * a contact folder that also holds a moved message reports one more than it lists. A shortfall is
 * therefore judged again by the count of the items of the listed class. A shortfall that count
 * does not explain, or a count Graph does not report, fails the listing (issue #1142).
 */
export async function assert_item_listing_complete(outcome: ItemListing): Promise<void> {
  const { listing, listed_count, reported_count } = outcome;
  if (reported_count === undefined || listed_count >= reported_count) {
    assert_listing_complete(listing, listed_count, reported_count);
    return;
  }
  const class_count = await outcome.read_class_count();
  if (class_count !== undefined && listed_count >= class_count) return;
  throw new ListingIncompleteError(listing, listed_count, class_count ?? reported_count);
}
