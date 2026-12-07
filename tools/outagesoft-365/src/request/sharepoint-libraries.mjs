/**
 * SharePoint document libraries are drives. A SharePoint backup reads them
 * through `/drives/{id}/...`, the same paths a OneDrive backup uses, so the
 * path alone classifies them `onedrive`. The relay therefore keeps, per run,
 * the drive ids SharePoint has named, and classifies a `/drives/{id}` request
 * for one of them as `sharepoint`.
 *
 * Ids are learned from two places:
 *   - the JSON body of a successful `GET /sites/{site}/drives` (each
 *     `value[].id`, every page) or `GET /sites/{site}/drive` (its `id`), read
 *     as it streams past and recorded before the response ends
 *     (relay/library-listing-tap.mjs);
 *   - the path of a request under `/sites/{site}/drives/{id}/...`.
 *
 * Determinism: a client learns a library's id from that listing, so its first
 * `/drives/{id}` request arrives after the id is recorded, and a request's
 * service does not depend on timing. A drive the run never saw named under
 * `/sites/` stays `onedrive`. The service is not part of a request's identity
 * and replay schedules by identity, so `--replay` is unaffected.
 *
 * Ids are held in memory only, like every raw id the relay sees; the journal
 * records only the resulting service.
 */

/** Creates the per-run set of drive ids known to be SharePoint document libraries. */
export function create_library_registry() {
  const ids = new Set();
  return {
    /** Records a library's drive id; ignores anything that is not a non-empty string. */
    remember(id) {
      if (typeof id === 'string' && id.length > 0) ids.add(id);
    },
    /** True when `id` was named as a SharePoint library earlier in this run. */
    has(id) {
      return id !== null && ids.has(id);
    },
  };
}

/** Decodes a path segment; an undecodable one is used as written. */
function decode_segment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Raw path segments after the Graph version prefix, without the query; case is kept. */
function raw_segments(path) {
  const segments = String(path).split('?')[0].split('/').filter(Boolean);
  if (/^(v1\.0|beta)$/i.test(segments[0] ?? '')) segments.shift();
  return segments;
}

const KEYED_DRIVES = /^drives\('(.+)'\)$/i;

/** The drive id of a `/drives/{id}/...` or `/drives('{id}')/...` path, or null. */
export function drive_id_of(path) {
  const [root, next] = raw_segments(path);
  if (!root) return null;
  if (root.toLowerCase() === 'drives') return next ? decode_segment(next) : null;
  const keyed = KEYED_DRIVES.exec(root);
  return keyed ? decode_segment(keyed[1]) : null;
}

/** The library id of a `/sites/{site}/.../drives/{id}/...` path, or null. */
export function site_drive_id_of(path) {
  const segments = raw_segments(path);
  if (segments[0]?.toLowerCase() !== 'sites') return null;
  const at = segments.findIndex((s, i) => i > 0 && s.toLowerCase() === 'drives');
  return at > 0 && segments[at + 1] ? decode_segment(segments[at + 1]) : null;
}

/** True for a GET whose response names a site's libraries: `/sites/{site}/drives` or `/drive`. */
export function is_library_listing(method, path) {
  if (String(method).toUpperCase() !== 'GET') return false;
  const segments = raw_segments(path).map((s) => s.toLowerCase());
  const last = segments[segments.length - 1];
  return segments[0] === 'sites' && segments.length > 2 && (last === 'drives' || last === 'drive');
}

/** The drive ids a library listing body names: every `value[].id`, or the single drive's `id`. */
export function library_ids_in_body(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return [];
  }
  if (Array.isArray(body?.value)) return body.value.map((drive) => drive?.id).filter(is_id);
  return is_id(body?.id) ? [body.id] : [];
}

/** True for a usable drive id. */
function is_id(value) {
  return typeof value === 'string' && value.length > 0;
}

/** Records the library a `/sites/{site}/drives/{id}/...` request names. */
export function learn_library_from_path(service, path, registry) {
  if (service === 'sharepoint') registry.remember(site_drive_id_of(path));
}

/** The request's service once known libraries are applied: `sharepoint` for a library's `/drives/{id}`. */
export function apply_library_service(service, path, registry) {
  if (service !== 'onedrive') return service;
  return registry.has(drive_id_of(path)) ? 'sharepoint' : service;
}
