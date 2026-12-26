/**
 * Yields `items` in order, `page_size` at a time, and removes each page from the array, so items
 * the consumer is done with can be freed while it reads on (issue #1169). `items` ends up empty.
 */
export function* drain_in_pages<T>(items: T[], page_size: number): Generator<T[]> {
  // Reversed once, because taking pages off the front of a long array costs a move of the rest.
  items.reverse();
  while (items.length > 0) yield items.splice(-page_size).reverse();
}
