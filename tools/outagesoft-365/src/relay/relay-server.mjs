/**
 * The relay: a plain HTTP server on 127.0.0.1 that receives re-routed
 * Microsoft 365 requests, decides a fault for each, executes it, and journals
 * the exchange.
 *
 * Security boundaries:
 *   - Listens on 127.0.0.1 only, on an ephemeral port.
 *   - The first path segment must be the per-run token (compared in constant
 *     time); anything else gets 404 and is never forwarded.
 *   - Only https origins on the Microsoft 365 allowlist are accepted, so the
 *     relay cannot be used to reach an arbitrary host.
 *
 * Robustness: a bug while planning, executing or journaling an exchange turns
 * into a journaled `relay_error` and a 502 `outagesoftRelayError` (or a
 * dropped connection once headers are out), never a hung socket or a crashed
 * relay, because the relay runs in the same process that must still write the
 * journal and report after the child exits.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { format_exchange_line } from './exchange-line.mjs';
import { create_exchange, drop_connection, read_request_body, send_response } from './exchange.mjs';
import { FAULT_IDS } from '../faults/fault-catalog.mjs';
import { execute_exchange } from './fault-executor.mjs';
import { plan_fault } from '../planning/fault-planner.mjs';
import { create_reorder_gate } from '../faults/response-reorder.mjs';
import { build_journal_entry } from './journal.mjs';
import { is_m365_host } from '../request/m365-hosts.mjs';
import { decode_relay_path } from '../request/relay-route.mjs';
import { attempt_key } from '../planning/replay-schedule.mjs';
import { create_identity_ordinals } from '../request/identity-ordinals.mjs';
import { create_library_registry } from '../request/sharepoint-libraries.mjs';
import { mark_read_only_batch } from '../request/batch-idempotency.mjs';
import {
  assign_identity,
  describe_request,
  should_preread_body,
} from '../request/request-facts.mjs';
import { request_rng } from '../planning/seeded-random.mjs';
import { create_upstream_agents, FORCE_HEADER } from './upstream-forwarder.mjs';

/** Longest the relay waits at shutdown for in-flight exchanges to journal themselves. */
const SHUTDOWN_GRACE_MS = 2000;

/** A data-free description of an internal error: its name and code, never request content. */
export function describe_error(error) {
  const name = error?.name ?? 'Error';
  const code = error?.code ? ` ${error.code}` : '';
  // The first stack frame locates the bug; directories are dropped because they carry a username.
  const where =
    String(error?.stack ?? '')
      .split('\n')[1]
      ?.trim()
      .replace(/\S*[\\/]/g, '') ?? '';
  return `${name}${code}${where ? ` ${where}` : ''}`.slice(0, 200);
}

/** Constant-time comparison of the presented token with the run token. */
function token_matches(presented, expected) {
  const a = Buffer.from(String(presented));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Answers a request the relay refuses to handle, and notes it in the journal. */
function refuse(res, status, journal, note) {
  journal.write_relay_error(note);
  res.writeHead(status, { 'content-type': 'text/plain', connection: 'close' });
  res.end(status === 404 ? 'Not Found' : 'Forbidden');
}

/** The relay's per-run settings, counters and dependencies, shared by every handler. */
function create_relay_state(config) {
  const {
    token,
    identity_secret,
    seed,
    plan,
    journal,
    upstream_base,
    quiet,
    allow_force,
    replay_source,
  } = config;
  return {
    settings: { token, identity_secret, seed, plan, journal, quiet, allow_force, replay_source },
    started: performance.now(),
    ordinals: create_identity_ordinals(),
    stats: { relayed: 0, rejected: 0, relay_errors: 0, first_request_at_ms: null },
    replay: { applied: new Set(), encountered: new Set(), unscheduled_requests: 0 },
    deps: {
      agents: create_upstream_agents(),
      upstream_base,
      reorder_gate: create_reorder_gate(),
      // SharePoint library drive ids seen this run, so `/drives/{id}` can be told from OneDrive.
      libraries: create_library_registry(),
    },
    open_exchanges: 0,
    drained: () => {},
  };
}

/** Takes Graph's error code from the upstream when the client received the upstream's own error. */
function adopt_upstream_graph_error(ex) {
  if (
    !ex.graph_error &&
    ex.delivered.status >= 400 &&
    ex.delivered.status === ex.upstream?.status
  ) {
    ex.graph_error = ex.upstream_error_code;
  }
}

/** Counts an exchange against the replay schedule: unscheduled, encountered, applied. */
function record_replay_attempt(relay, ex) {
  const { replay_source } = relay.settings;
  if (!replay_source) return;
  const key = attempt_key(ex.identity_key, ex.occurrence);
  if (!replay_source.seen.has(key)) relay.replay.unscheduled_requests += 1;
  if (replay_source.schedule.has(key)) relay.replay.encountered.add(key);
  if (ex.fault?.source === 'replay' && !ex.fault.skipped) relay.replay.applied.add(key);
}

/** Identifies an exchange that has no identity yet, and writes its journal entry. */
function journal_exchange(relay, ex) {
  const { identity_secret, journal } = relay.settings;
  // The client left while its body was being pre-read: identify it without the body.
  if (!ex.identity_key) assign_identity(ex, identity_secret, relay.ordinals);
  adopt_upstream_graph_error(ex);
  journal.write_entry(build_journal_entry(ex));
}

/** Prints the exchange's one-line summary to stderr unless the run is quiet. */
function print_exchange_line(relay, ex) {
  if (!relay.settings.quiet) process.stderr.write(`${format_exchange_line(ex)}\n`);
}

/**
 * Journals a finished exchange, counts it against the replay schedule, lets a held response go
 * once it was delivered, and prints its line; never throws.
 */
function on_exchange_finished(relay, ex) {
  relay.open_exchanges -= 1;
  try {
    journal_exchange(relay, ex);
    record_replay_attempt(relay, ex);
    if (ex.delivered.outcome === 'complete') relay.deps.reorder_gate.note_delivered();
    print_exchange_line(relay, ex);
  } catch (error) {
    relay.stats.relay_errors += 1;
    relay.settings.journal.write_relay_error(`journaling failed: ${describe_error(error)}`);
  }
  if (relay.open_exchanges === 0) relay.drained();
}

/** Plans the fault for an exchange from its facts. */
function decide_fault(relay, ex, req) {
  const { allow_force, seed, plan, replay_source } = relay.settings;
  const forced = allow_force ? req.headers[FORCE_HEADER] : undefined;
  return plan_fault({
    request: { service: ex.service, kind: ex.kind, method: ex.method },
    elapsed_ms: ex.t - relay.stats.first_request_at_ms,
    plan,
    rng: request_rng(seed, ex.identity_key, ex.occurrence),
    forced_id: FAULT_IDS.includes(forced) ? forced : undefined,
    replay_entry: replay_source?.schedule.get(attempt_key(ex.identity_key, ex.occurrence)),
  });
}

/** Turns an internal failure into a journaled relay_error and a 502 (or a drop). */
function fail_exchange(relay, ex, error) {
  relay.stats.relay_errors += 1;
  ex.relay_error = describe_error(error);
  if (ex.client_gone) return;
  if (ex.res.headersSent)
    return drop_connection(
      ex,
      'relay_error',
      'close',
      'socket destroyed by relay after a relay error',
    );
  ex.forced_outcome = 'relay_error';
  const body = JSON.stringify({
    error: { code: 'outagesoftRelayError', message: 'outagesoft-365 relay error' },
  });
  send_response(ex, 502, { 'content-type': 'application/json' }, body);
}

/** Why a request must be refused (no run token, or a host off the allowlist), or null to relay it. */
function route_refusal(route, token) {
  if (!route || !token_matches(route.token, token)) {
    return { status: 404, note: 'rejected a request without the run token' };
  }
  const target = new URL(route.origin);
  if (target.protocol !== 'https:' || !is_m365_host(target.hostname)) {
    return {
      status: 403,
      note: 'rejected a request for a host outside the Microsoft 365 allowlist',
    };
  }
  return null;
}

/** Counts a relayed request and creates its exchange, journaled once its response closes. */
function open_exchange(relay, route, req, res) {
  const t = Math.round(performance.now() - relay.started);
  relay.stats.first_request_at_ms ??= t;
  relay.stats.relayed += 1;
  const facts = describe_request({
    route,
    req,
    identity_secret: relay.settings.identity_secret,
    ordinals: relay.ordinals,
    libraries: relay.deps.libraries,
    seq: relay.stats.relayed,
    t,
  });
  const ex = create_exchange(req, res, facts, (finished) => on_exchange_finished(relay, finished));
  relay.open_exchanges += 1;
  return ex;
}

/** Identifies the exchange, plans its fault and executes it; a failure becomes a relay error. */
async function run_exchange(relay, ex, req) {
  try {
    // A small JSON body is part of the identity, so it is read before planning.
    if (should_preread_body(ex) && !(await read_request_body(ex))) return;
    mark_read_only_batch(ex);
    assign_identity(ex, relay.settings.identity_secret, relay.ordinals);
    ex.fault = decide_fault(relay, ex, req);
    await execute_exchange(ex, relay.deps);
  } catch (error) {
    fail_exchange(relay, ex, error);
  }
}

/** Refuses a request that may not be relayed, or relays it as one exchange. */
async function handle_request(relay, req, res) {
  // Errors on either stream surface through the exchange's close handling; unhandled they would crash.
  req.on('error', () => {});
  res.on('error', () => {});
  const route = decode_relay_path(req.url);
  const refusal = route_refusal(route, relay.settings.token);
  if (refusal) {
    relay.stats.rejected += 1;
    return refuse(res, refusal.status, relay.settings.journal, refusal.note);
  }
  const ex = open_exchange(relay, route, req, res);
  await run_exchange(relay, ex, req);
}

/** Answers a request that failed before it became an exchange with a journaled 502. */
function answer_setup_failure(relay, res, error) {
  relay.stats.relay_errors += 1;
  relay.settings.journal.write_relay_error(`request setup failed: ${describe_error(error)}`);
  if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      error: { code: 'outagesoftRelayError', message: 'outagesoft-365 relay error' },
    }),
  );
}

/** Creates the relay's HTTP server; it is not listening yet. */
function create_relay_server(relay) {
  const server = createServer((req, res) => {
    // Only reachable when the request failed before it became an exchange.
    handle_request(relay, req, res).catch((error) => answer_setup_failure(relay, res, error));
  });
  // Uploads may legitimately take longer than Node's default 5 minute request timeout.
  server.requestTimeout = 0;
  server.on('clientError', (_error, socket) => socket.destroy());
  return server;
}

/** Listens on an ephemeral 127.0.0.1 port; rejects if the server cannot bind. */
function listen_on_loopback(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

/** Divergence counters for a replay run, or null for a fresh run. */
function replay_stats(relay) {
  const { replay_source } = relay.settings;
  if (!replay_source) return null;
  return {
    of: replay_source.name,
    scheduled: replay_source.schedule.size,
    applied: relay.replay.applied.size,
    not_encountered: replay_source.schedule.size - relay.replay.encountered.size,
    unscheduled_requests: relay.replay.unscheduled_requests,
  };
}

/** Stops listening, drops every connection (held ones included) and waits for journaling. */
async function close_relay(relay, server) {
  server.close();
  server.closeAllConnections();
  relay.deps.agents.destroy();
  if (relay.open_exchanges > 0) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
      relay.drained = () => (clearTimeout(timer), resolve());
    });
  }
}

/** Starts the relay. Resolves with { url, stats, replay_stats(), close() } once listening. */
export async function start_relay(config) {
  const relay = create_relay_state(config);
  const server = create_relay_server(relay);
  await listen_on_loopback(server);
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stats: relay.stats,
    replay_stats: () => replay_stats(relay),
    close: () => close_relay(relay, server),
  };
}
