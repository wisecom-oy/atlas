/**
 * Read-only `$batch` detection. A JSON batch is a POST, so the POST rule makes
 * it non-idempotent, but a batch whose sub-requests are all GET changes
 * nothing and re-sending it after a lost response is correct.
 *
 * The body is whatever the client sent, so it is parsed defensively and every
 * doubt keeps the batch a write (fail closed): a body the relay did not read
 * (over the pre-read cap, chunked, not JSON), a body that does not parse, no
 * non-empty `requests` array, or any sub-request whose `method` is not the
 * string GET. Graph requires `method` on every sub-request, so a missing one is
 * never read as GET.
 */

/** Matches GET in any letter case. Without the `u` flag, `i` never folds a non-ASCII letter onto g, e or t. */
const GET_METHOD = /^get$/i;

/** True for a sub-request object whose method is the string GET, in any letter case. */
function is_get_sub_request(sub) {
  if (sub === null || typeof sub !== 'object' || Array.isArray(sub)) return false;
  return typeof sub.method === 'string' && GET_METHOD.test(sub.method);
}

/** Parses a JSON body, or returns undefined when it is not valid JSON. */
function parse_json_body(body_buffer) {
  try {
    return JSON.parse(body_buffer.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** True when the body is a JSON batch with at least one sub-request and every sub-request is a GET. */
export function is_read_only_batch_body(body_buffer) {
  if (!Buffer.isBuffer(body_buffer) || body_buffer.length === 0) return false;
  const body = parse_json_body(body_buffer);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false;
  const { requests } = body;
  return Array.isArray(requests) && requests.length > 0 && requests.every(is_get_sub_request);
}

/**
 * Marks a POST `$batch` idempotent when its pre-read body holds only GET
 * sub-requests. Call after the body read; an unread body leaves the POST rule.
 */
export function mark_read_only_batch(ex) {
  if (ex.kind !== 'batch' || ex.method !== 'POST' || !ex.body_buffer) return;
  if (is_read_only_batch_body(ex.body_buffer)) ex.idempotent = true;
}
