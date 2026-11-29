import { ConfigError } from '@wisecom/atlas-types';

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;

/** Where a page of one channel's threads starts, and how many it holds. */
export interface ChannelPageWindow {
  /** The root ID the previous page ended on; undefined for the first page. */
  readonly after: string | undefined;
  readonly limit: number;
}

/** What a cursor carries: the page it continues and the root ID it continues after. */
interface CursorBody {
  readonly snapshot_id: string;
  readonly channel_id: string;
  readonly after: string;
}

/**
 * Orders root message IDs. Teams IDs are the post time in milliseconds, so numeric IDs compare
 * as numbers, which keeps the order chronological; anything else compares as text. The order is
 * total and depends on the IDs alone, so it is the same on every read of an immutable snapshot.
 */
export function compare_root_ids(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b) && a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The validated window of a read: the cursor's position, and a limit of 1 to 200 (default 50). */
export function page_window(
  snapshot_id: string,
  channel_id: string,
  options: { readonly cursor?: string | undefined; readonly limit?: number | undefined },
): ChannelPageWindow {
  const limit = options.limit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new ConfigError(`limit must be a whole number from 1 to ${MAX_PAGE_LIMIT}`);
  }
  const after =
    options.cursor === undefined
      ? undefined
      : cursor_position(options.cursor, snapshot_id, channel_id);
  return { after, limit };
}

/**
 * The root IDs of one page and whether more follow. A page starts after the cursor's root ID
 * rather than at its index, so it does not depend on where the previous page ended.
 */
export function select_page(
  root_ids: readonly string[],
  window: ChannelPageWindow,
): { readonly page: string[]; readonly has_more: boolean } {
  const ordered = [...root_ids].sort(compare_root_ids);
  const { after } = window;
  const start =
    after === undefined ? 0 : ordered.findIndex((id) => compare_root_ids(id, after) > 0);
  if (start < 0) return { page: [], has_more: false };
  const page = ordered.slice(start, start + window.limit);
  return { page, has_more: start + page.length < ordered.length };
}

/** An opaque cursor that continues after `after` in this channel of this snapshot. */
export function encode_cursor(snapshot_id: string, channel_id: string, after: string): string {
  const body: CursorBody = { snapshot_id, channel_id, after };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/** The root ID a cursor continues after. A cursor from another snapshot or channel is refused. */
function cursor_position(cursor: string, snapshot_id: string, channel_id: string): string {
  const body = decode_cursor(cursor);
  if (body === undefined) throw new ConfigError('cursor is not one readChannel returned');
  if (body.snapshot_id !== snapshot_id || body.channel_id !== channel_id) {
    throw new ConfigError('cursor belongs to another snapshot or channel');
  }
  return body.after;
}

function decode_cursor(cursor: string): CursorBody | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const { snapshot_id, channel_id, after } = parsed as Record<string, unknown>;
  if (typeof snapshot_id !== 'string' || typeof channel_id !== 'string') return undefined;
  if (typeof after !== 'string') return undefined;
  return { snapshot_id, channel_id, after };
}
