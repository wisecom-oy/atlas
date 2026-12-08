/**
 * graph-tap: records every HTTP request Atlas sends to Microsoft Graph.
 *
 * Loaded with `node --import`, so it observes the real process without a proxy,
 * a CA certificate, or elevated privileges. Every Graph call in Atlas goes
 * through global `fetch` -- the Graph SDK's HTTPMessageHandler calls it directly,
 * and the OneDrive/SharePoint chunked transfer paths call it themselves -- and
 * global `fetch` is undici, which publishes its request lifecycle on
 * node:diagnostics_channel. Subscribing there sees all of it.
 *
 * Output is written for an LLM to read, so it is deliberately lean: an allowlist
 * of diagnostically useful headers rather than everything undici reports, opaque
 * tokens elided down to their byte count, and IDs templated so repeated calls
 * collapse into one shape in `graph-tap summary`.
 *
 * Subscriber callbacks run synchronously inside undici and must never throw,
 * so every handler body is wrapped.
 */
import dc from 'node:diagnostics_channel';
import { mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { brotliDecompressSync, constants, gunzipSync, inflateSync } from 'node:zlib';
import { DEFAULT_HOSTS, normalize_url } from './redact.mjs';
import { header_value, pick_headers } from './headers.mjs';

/**
 * The only response headers kept. Everything else undici reports -- ags
 * diagnostics, HSTS, trace IDs, CORS preflight noise -- is bloat for analysis.
 * This list is throttling and shape information, which is what Graph problems
 * actually turn out to be.
 */
const KEEP_RESPONSE_HEADERS = new Set([
  'retry-after',
  'ratelimit-limit',
  'ratelimit-remaining',
  'ratelimit-reset',
  'x-ms-throttle-limit-percentage',
  'x-ms-throttle-scope',
  'x-ms-throttle-information',
  'x-ms-resource-unit',
  'content-type',
  'location',
]);

/** Request headers kept. Never `authorization`: it is a live bearer token. */
const KEEP_REQUEST_HEADERS = new Set([
  'content-type',
  'content-range',
  'range',
  'prefer',
  'if-match',
]);

const host_filter = new RegExp(process.env.GRAPH_TAP_HOSTS || DEFAULT_HOSTS, 'i');
const capture_all = process.env.GRAPH_TAP_ALL === '1';
const capture_bodies = process.env.GRAPH_TAP_BODIES === '1';
const capture_headers = process.env.GRAPH_TAP_HEADERS === '1';
const body_limit = Number(process.env.GRAPH_TAP_BODY_LIMIT || 2048);
const quiet = process.env.GRAPH_TAP_QUIET === '1';
const out_path =
  process.env.GRAPH_TAP_OUT || `.graph-tap/${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;

/** Error payloads are always read, capped: a Graph error code is the whole point. */
const ERROR_BODY_LIMIT = 2048;

mkdirSync(dirname(out_path), { recursive: true });
const fd = openSync(out_path, 'a');
const run_started = Date.now();

/** Per-request state, keyed by the request object undici shares across channels. */
const tracked = new WeakMap();
const totals = { requests: 0, by_status: {}, rx: 0, tx: 0 };

/**
 * Decodes a response body captured off the wire.
 *
 * Graph gzips its error payloads, and diagnostics_channel hands over the raw
 * compressed bytes, so without this the error code -- the single most useful
 * field in a capture -- is binary noise. Z_SYNC_FLUSH lets a body that hit the
 * capture cap still decode instead of throwing on a truncated stream.
 */
function decode_body(buffer, encoding) {
  try {
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      return gunzipSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH }).toString('utf8');
    }
    if (encoding === 'deflate') {
      return inflateSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH }).toString('utf8');
    }
    if (encoding === 'br') {
      return brotliDecompressSync(buffer, {
        finishFlush: constants.BROTLI_OPERATION_FLUSH,
      }).toString('utf8');
    }
  } catch {
    /* fall through: a partial or unexpected encoding is better shown raw */
  }
  return buffer.toString('utf8');
}

/**
 * Pulls `error.code` and `error.message` out of a Graph error payload.
 *
 * Messages are flattened to one line and clipped: Graph pads some of them with
 * multi-line token diagnostics that add nothing to an analysis.
 */
function parse_graph_error(text) {
  const one_line = (s) => s.replace(/\s+/g, ' ').trim();
  try {
    const body = JSON.parse(text);
    const err = body?.error ?? body;
    if (!err) return undefined;
    const code = err.code ?? err.error;
    const message = typeof err.message === 'string' ? err.message : err.message?.value;
    if (!code && !message) return undefined;
    return { code, message: message ? one_line(message).slice(0, 200) : undefined };
  } catch {
    const trimmed = one_line(text).slice(0, 160);
    return trimmed ? { message: trimmed } : undefined;
  }
}

/** Wraps a subscriber so a bug here can never break the process it observes. */
function safely(handler) {
  return (message) => {
    try {
      handler(message);
    } catch {
      /* observation must never affect the observed process */
    }
  };
}

/** Records one finished request: one JSON line in the capture, the run totals, and the live log. */
function finish(request, extra) {
  const slot = tracked.get(request);
  if (!slot || slot.done) return;
  slot.done = true;

  const record = build_record(slot, extra);
  writeSync(fd, `${JSON.stringify(record)}\n`);
  count_record(slot, record);
  if (!quiet) print_record(record);
}

/** The capture line for a finished request, with only the headers and body parts that were kept. */
function build_record(slot, extra) {
  const record = {
    t: slot.started - run_started,
    method: slot.method,
    url: slot.url,
    ...extra,
    ms: Math.round(performance.now() - slot.clock),
  };
  if (slot.tx) record.tx = slot.tx;
  if (slot.rx) record.rx = slot.rx;
  attach_headers(record, slot);
  if (slot.status >= 400 && slot.error_chunks.length) {
    const encoding = header_value(slot.res_headers, 'content-encoding');
    const parsed = parse_graph_error(decode_body(Buffer.concat(slot.error_chunks), encoding));
    if (parsed) record.graph_error = parsed;
  }
  if (capture_bodies && slot.body) record.body = slot.body;
  return record;
}

/** Adds the kept response headers, and the kept request headers when headers are captured. */
function attach_headers(record, slot) {
  const res_headers = pick_headers(slot.res_headers, KEEP_RESPONSE_HEADERS);
  // content-type is only interesting when it is not the usual JSON.
  if (res_headers['content-type']?.startsWith('application/json'))
    delete res_headers['content-type'];
  if (Object.keys(res_headers).length) record.res_headers = res_headers;

  if (capture_headers) {
    const req_headers = pick_headers(slot.req_headers, KEEP_REQUEST_HEADERS);
    if (Object.keys(req_headers).length) record.req_headers = req_headers;
  }
}

/** Adds a finished request to the run totals. */
function count_record(slot, record) {
  totals.requests += 1;
  totals.tx += slot.tx;
  totals.rx += slot.rx;
  const key = status_key(record);
  totals.by_status[key] = (totals.by_status[key] || 0) + 1;
}

/**
 * The totals bucket for a record. A failure that already had a status is a response-body failure,
 * not a transport one.
 */
function status_key(record) {
  if (!record.failed) return String(record.status);
  return record.status ? `${record.status}+failed` : 'failed';
}

/** Prints one line per request to stderr while the capture runs. */
function print_record(record) {
  const label = record.failed ? `ERR ${record.failed}` : record.status;
  const detail = record.graph_error?.code ? ` ${record.graph_error.code}` : '';
  process.stderr.write(
    `[graph-tap] ${label}${detail} ${record.method} ${record.url} ${record.ms}ms\n`,
  );
}

dc.channel('undici:request:create').subscribe(
  safely(({ request }) => {
    const origin = String(request.origin);
    if (!capture_all && !host_filter.test(origin)) return;
    tracked.set(request, {
      started: Date.now(),
      clock: performance.now(),
      method: request.method,
      url: normalize_url(origin, request.path),
      req_headers: request.headers,
      tx: 0,
      rx: 0,
      body: '',
      error_chunks: [],
      error_bytes: 0,
      done: false,
    });
  }),
);

dc.channel('undici:request:bodyChunkSent').subscribe(
  safely(({ request, chunk }) => {
    const slot = tracked.get(request);
    if (!slot) return;
    slot.tx += chunk.length;
    if (capture_bodies && slot.body.length < body_limit) {
      slot.body += Buffer.from(chunk)
        .subarray(0, body_limit - slot.body.length)
        .toString('utf8');
    }
  }),
);

dc.channel('undici:request:headers').subscribe(
  safely(({ request, response }) => {
    const slot = tracked.get(request);
    if (!slot) return;
    slot.status = response.statusCode;
    slot.res_headers = response.headers;
  }),
);

dc.channel('undici:request:bodyChunkReceived').subscribe(
  safely(({ request, chunk }) => {
    const slot = tracked.get(request);
    if (!slot) return;
    slot.rx += chunk.length;
    // Only error payloads are buffered: a 512 MiB file download must not be.
    // Kept as raw bytes because Graph gzips them; decoding happens in finish().
    if (slot.status >= 400 && slot.error_bytes < ERROR_BODY_LIMIT) {
      const room = ERROR_BODY_LIMIT - slot.error_bytes;
      slot.error_chunks.push(Buffer.from(chunk).subarray(0, room));
      slot.error_bytes += Math.min(room, chunk.length);
    }
  }),
);

dc.channel('undici:request:trailers').subscribe(
  safely(({ request }) => {
    const slot = tracked.get(request);
    if (slot) finish(request, { status: slot.status });
  }),
);

dc.channel('undici:request:error').subscribe(
  safely(({ request, error }) => {
    const slot = tracked.get(request);
    if (!slot) return;
    // A failure after the response headers arrived still has a status, and dropping it made a
    // cancelled body indistinguishable from a request that never reached the server. `failed`
    // stays either way, so a truncated body is never read as a clean response (issue #373).
    finish(request, {
      ...(slot.status ? { status: slot.status } : {}),
      failed: String(error?.message || error).slice(0, 120),
    });
  }),
);

process.on('exit', () => {
  if (quiet) return;
  const statuses = Object.entries(totals.by_status)
    .map(([status, count]) => `${status}=${count}`)
    .join(' ');
  process.stderr.write(
    `[graph-tap] ${totals.requests} requests (${statuses || 'none'}), ` +
      `tx ${totals.tx}B rx ${totals.rx}B -> ${out_path}\n`,
  );
});
