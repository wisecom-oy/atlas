import type { SnapshotItemPageOptions } from '@wisecom/atlas-types';
import { camelize, type Camelize } from '@wisecom/atlas-types/public/case-convert';

const DEFAULT_PAGE_SIZE = 1_000;

/**
 * Yields the camelCase pages of a `listSnapshotItems` call. `open` starts the listing for a page
 * size once the caller reads the first page, which is also when invalid options are refused.
 */
export async function* read_item_pages<T>(
  options: SnapshotItemPageOptions | undefined,
  method: string,
  open: (page_size: number) => AsyncIterable<T[]> | Promise<AsyncIterable<T[]>>,
): AsyncGenerator<Camelize<T>[]> {
  const page_size = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(page_size) || page_size < 1) {
    throw new TypeError(`${method} requires pageSize to be a whole number of at least 1`);
  }
  for await (const page of await open(page_size)) yield page.map((item) => camelize(item));
}
