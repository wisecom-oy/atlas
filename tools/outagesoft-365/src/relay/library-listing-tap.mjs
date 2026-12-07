/**
 * Reads SharePoint library ids out of a `/sites/{site}/drives` response as it
 * streams to the client (request/sharepoint-libraries.mjs explains why).
 *
 * The body passes through unchanged and unbuffered: chunks are copied aside,
 * up to a cap, while each one is still yielded to the consumer. The ids are
 * recorded when the upstream body has been read to its end and before the
 * consumer sees that end, so they are known before the client can finish
 * parsing the listing and ask for a library. A listing larger than the cap,
 * cut short, or not JSON teaches nothing and is still delivered as received.
 */
import { decode_content, is_json_content_type } from './body-encoding.mjs';
import { is_library_listing, library_ids_in_body } from '../request/sharepoint-libraries.mjs';

/** Largest library listing read for drive ids; a listing page of 200 drives is far below it. */
export const LISTING_CAP_BYTES = 1024 * 1024;

/** True when this response may name libraries: a successful JSON listing under `/sites/`. */
function is_listing_response(ex, up_res) {
  return (
    ex.service === 'sharepoint' &&
    up_res.statusCode === 200 &&
    is_library_listing(ex.method, ex.path) &&
    is_json_content_type(up_res.headers['content-type'])
  );
}

/** Records the drive ids a complete listing body names; an undecodable body names none. */
function learn_libraries(chunks, up_res, registry) {
  try {
    const decoded = decode_content(Buffer.concat(chunks), up_res.headers['content-encoding']);
    if (!decoded) return;
    for (const id of library_ids_in_body(decoded.toString('utf8'))) registry.remember(id);
  } catch {
    /* a body that does not decode names no library */
  }
}

/** Yields `body` unchanged, then learns the libraries it named once it has ended. */
async function* copy_and_learn(body, up_res, registry) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes <= LISTING_CAP_BYTES) chunks.push(chunk);
    yield chunk;
  }
  if (bytes <= LISTING_CAP_BYTES) learn_libraries(chunks, up_res, registry);
}

/** Wraps the upstream body so a library listing teaches `registry` its drive ids; others pass as is. */
export function tap_library_listing(ex, up_res, body, registry) {
  return is_listing_response(ex, up_res) ? copy_and_learn(body, up_res, registry) : body;
}
