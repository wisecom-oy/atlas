/**
 * Listing identity: which enumeration a request reads, so a restart of a listing can be told
 * apart from a different listing. Pure; only its keyed digest reaches the journal.
 *
 * The base identity is too narrow for this. A client that restarts after `resyncRequired` sends a
 * request that differs from the rejected link in more than its cursor:
 *   - Graph writes continuation links in OData key form, `mailFolders('id')`, and without the
 *     client's `$select`, while the client's first request uses `mailFolders/id?$select=...`;
 *   - Atlas's Teams backup falls back from `channels/{id}/messages/delta` to `channels/{id}/messages`;
 *   - an Atlas OneDrive request starts at `users/{id}/drives/{id}` and Graph's links may not.
 *
 * So the listing is the method, host and path with the query dropped, OData keys written as
 * segments, every segment decoded and lower-cased, a trailing delta function removed, and a
 * drive path cut back to `drives/{id}`. Lower-casing makes Graph's case-insensitive segment
 * names match; the cost is that two ids differing only in case would share a listing.
 */
const DELTA_FUNCTION = /^(microsoft\.graph\.)?delta(\(.*\))?$/;
const ODATA_KEY = /^([^(]+)\((.*)\)$/;
const QUOTED = /^'(.*)'$/;

/** Decodes a path segment; one that is not valid percent-encoding is kept as written. */
function decode_segment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Splits `name('key')` into `name` and `key`; any other segment is returned alone. */
function split_odata_key(segment) {
  const match = ODATA_KEY.exec(segment);
  if (!match || DELTA_FUNCTION.test(segment)) return [segment];
  const key = match[2].replace(QUOTED, '$1').replaceAll("''", "'");
  return key ? [match[1], key] : [match[1]];
}

/** Drops everything before `drives/{id}`, so a drive reached through a user or site is one listing. */
function from_drive(segments) {
  const at = segments.lastIndexOf('drives');
  return at > 0 && at < segments.length - 1 ? segments.slice(at) : segments;
}

/** Lower-cased, decoded path segments with OData keys split out and a trailing delta removed. */
function listing_segments(raw_path) {
  const path = String(raw_path).split('?')[0];
  const segments = path
    .split('/')
    .filter(Boolean)
    .flatMap((s) => split_odata_key(decode_segment(s).toLowerCase()));
  if (DELTA_FUNCTION.test(segments[segments.length - 1] ?? '')) segments.pop();
  return from_drive(segments);
}

/** The listing a request reads: method, host and normalised path, the same for every restart. */
export function listing_identity(method, origin, raw_path) {
  const segments = listing_segments(raw_path);
  return `${String(method).toUpperCase()} ${String(origin).toLowerCase()}/${segments.join('/')}`;
}
