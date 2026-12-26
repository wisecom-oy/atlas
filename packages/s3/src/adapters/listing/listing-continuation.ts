/**
 * Returns the marker a truncated listing page names for the next request.
 *
 * A truncated page without one cannot be continued: requesting again without a marker returns the
 * first page, so a loop that carries on lists it forever, and one that stops reads a partial
 * listing as complete. Some backends omit the marker on a final page, which is fine and is why
 * only a truncated page is held to this.
 */
export function require_continuation_marker(marker: string | undefined): string {
  if (!marker) throw new Error('Storage listing was truncated without a marker to continue from');
  return marker;
}
