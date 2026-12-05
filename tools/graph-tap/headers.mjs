/**
 * Reads the response headers undici publishes on `undici:request:headers`.
 *
 * Their shape depends on the protocol. Over HTTP/1.1 they are a flat
 * `[name, value, name, value]` array of Buffers. Over HTTP/2, which is how
 * Node's fetch reaches graph.microsoft.com, they are a null-prototype object
 * of lowercase names whose values are strings, or arrays for a repeated header.
 * Reading only the array form recorded no header and no Graph error code for
 * any Graph response (issue #1026).
 */

/** Returns the headers as `[lowercase name, value]` pairs, whichever shape undici used. */
export function header_entries(raw) {
  if (Array.isArray(raw)) {
    const entries = [];
    for (let i = 0; i < raw.length - 1; i += 2) {
      entries.push([String(raw[i]).toLowerCase(), String(raw[i + 1])]);
    }
    return entries;
  }
  if (raw === null || typeof raw !== 'object') return [];
  return Object.entries(raw).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((one) => [name.toLowerCase(), String(one)]),
  );
}

/** Picks an allowlisted subset of the headers; a repeated header keeps its last value. */
export function pick_headers(raw, allow) {
  const out = {};
  for (const [name, value] of header_entries(raw)) {
    if (allow.has(name)) out[name] = value;
  }
  return out;
}

/** Returns one header's value in lowercase, or undefined when it is absent. */
export function header_value(raw, name) {
  const entry = header_entries(raw).find(([entry_name]) => entry_name === name);
  return entry?.[1].toLowerCase();
}
