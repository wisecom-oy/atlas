import type { Client } from '@microsoft/microsoft-graph-client';
import {
  assert_item_listing_complete,
  assert_listing_complete,
  item_class_count_url,
  reported_collection_count,
  rethrow_if_access_denied,
  rethrow_if_mailbox_not_licensed,
  with_collection_count,
  with_graph_retry,
  type GraphRetryOptions,
} from '@wisecom/atlas-m365-graph';
import { is_record } from '@/services/shared/json-record';
import { append_all } from '@wisecom/atlas-core/utils/append-all';

export const CALENDARS_READ = 'Calendars.Read';
export const CALENDARS_READ_WRITE = 'Calendars.ReadWrite';

/** Graph reports each event under its immutable id so manifest keys survive calendar moves. */
const IMMUTABLE_ID_PREFER = 'IdType="ImmutableId"';

/** Options for one Graph read. `time_zone` asks Exchange to express start and end in that zone. */
export interface ReadOptions {
  readonly time_zone?: string | undefined;
  readonly beta?: boolean | undefined;
}

/** Base path for a mailbox's calendar endpoints. */
export function mailbox_url(mailbox_id: string): string {
  return `/users/${encodeURIComponent(mailbox_id)}`;
}

/** The Prefer header every calendar request sends: immutable ids, plus an output time zone when asked. */
export function prefer_header(time_zone?: string): string {
  if (time_zone === undefined) return IMMUTABLE_ID_PREFER;
  return `${IMMUTABLE_ID_PREFER}, outlook.timezone="${time_zone.replace(/"/g, '')}"`;
}

/**
 * Retry policy for a POST that creates an item, folder or attachment. Sending one again after a
 * 5xx or a timeout can create a second copy, so only a throttle response is retried (issue #624).
 * Once sent it finishes on Ctrl+C, since Graph may already have committed it (issue #879).
 */
export const CREATE_ONCE: GraphRetryOptions = { idempotent: false, complete_in_flight: true };

/**
 * Retry policy for a restore write that is safe to repeat, such as an update, a delete or a photo
 * PUT. Once sent it finishes on Ctrl+C instead of being cut off part-way (issue #879).
 */
export const WRITE_FINISHES_ONCE_SENT: GraphRetryOptions = { complete_in_flight: true };

/** Runs one Graph call with throttling retries, mapping permission and licence faults to their errors. */
export async function graph_call<T>(
  permission: string,
  call: (attempt_signal: AbortSignal) => Promise<T>,
  retry: GraphRetryOptions = {},
): Promise<T> {
  try {
    return await with_graph_retry(call, retry);
  } catch (err) {
    // Licence first: Graph reports MailboxNotEnabledForRESTAPI as a 403 too.
    rethrow_if_mailbox_not_licensed(err);
    rethrow_if_access_denied(err, [permission]);
    throw err;
  }
}

/** Fetches one JSON page or object. The body is untyped until the caller's type is applied. */
export async function get_json<T>(
  client: Client,
  url: string,
  permission: string,
  options: ReadOptions = {},
): Promise<T> {
  const base = client.api(url).header('Prefer', prefer_header(options.time_zone));
  const request = options.beta === true ? base.version('beta') : base;
  const body: unknown = await graph_call(permission, () => request.get());
  return body as T;
}

/** Reads a string field from a Graph response, failing loudly when Graph omits it. */
export function string_field(body: unknown, field: string): string {
  if (is_record(body)) {
    const value = body[field];
    if (typeof value === 'string') return value;
  }
  throw new Error(`Graph response has no ${field}`);
}

/** Every item of a paged collection, and the latest `@odata.count` any page reported. */
interface CollectedPages<T> {
  readonly items: T[];
  readonly reported_count: number | undefined;
}

/** Follows `@odata.nextLink` until exhausted, refusing to loop on a repeated link. */
async function read_pages<T>(
  client: Client,
  first_url: string,
  permission: string,
  options: ReadOptions = {},
): Promise<CollectedPages<T>> {
  const items: T[] = [];
  const seen = new Set<string>();
  let reported_count: number | undefined;
  let next: string | undefined = first_url;
  while (next !== undefined) {
    if (seen.has(next)) throw new Error('Graph paging did not advance');
    seen.add(next);
    const page: { value?: T[]; '@odata.nextLink'?: string } = await get_json(
      client,
      next,
      permission,
      options,
    );
    append_all(items, page.value ?? []);
    reported_count = reported_collection_count(page, reported_count);
    next = page['@odata.nextLink'];
  }
  return { items, reported_count };
}

/** Follows `@odata.nextLink` until exhausted, refusing to loop on a repeated link. */
export async function collect_pages<T>(
  client: Client,
  first_url: string,
  permission: string,
  options: ReadOptions = {},
): Promise<T[]> {
  return (await read_pages<T>(client, first_url, permission, options)).items;
}

/**
 * Lists a collection of backup units with `$count=true`. Throws `ListingIncompleteError` when the
 * pages hold fewer items than Graph counted, so a listing that ended early is never taken as the
 * whole collection (issue #853).
 */
export async function collect_listing<T>(
  client: Client,
  first_url: string,
  permission: string,
  listing: string,
): Promise<T[]> {
  const pages = await read_pages<T>(client, with_collection_count(first_url), permission);
  assert_listing_complete(listing, pages.items.length, pages.reported_count);
  return pages.items;
}

/** A collection of mailbox items, as `collect_item_listing` reads and checks it. */
export interface ItemCollection {
  readonly url: string;
  /** The query that selects and expands the fields the caller needs. */
  readonly query: string;
  /** The message class every item of the collection starts with, e.g. `IPM.Appointment`. */
  readonly item_class: string;
  /** How a listing error names it, e.g. `events in the target calendar`. */
  readonly listing: string;
}

/**
 * Lists a collection of items with `$count=true`. Throws `ListingIncompleteError` when the pages
 * end before every item of the collection's class was listed (issue #1142). A complete listing
 * costs no extra request.
 */
export async function collect_item_listing<T>(
  client: Client,
  collection: ItemCollection,
  permission: string,
  options: ReadOptions = {},
): Promise<T[]> {
  const first_url = with_collection_count(`${collection.url}?${collection.query}`);
  const pages = await read_pages<T>(client, first_url, permission, options);
  await assert_item_listing_complete({
    listing: collection.listing,
    listed_count: pages.items.length,
    reported_count: pages.reported_count,
    read_class_count: async () => {
      const url = item_class_count_url(collection.url, collection.item_class);
      return reported_collection_count(await get_json(client, url, permission), undefined);
    },
  });
  return pages.items;
}
