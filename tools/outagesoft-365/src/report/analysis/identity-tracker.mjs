/**
 * Follows each request identity across the run, in arrival order, for the completeness verdicts.
 *
 * `url_key` changes when a delta or skip token changes; `identity_key` does not (the engine removes
 * volatile parameters before hashing). That makes identity the right key for three questions:
 * was finished work fetched again, did a faulted paged request resume from its own page or restart
 * the enumeration, and was a faulted request ever satisfied later. Journals written before
 * `identity_key` existed fall back to `url_key`, which the evidence then says. When the journal
 * records a request body digest, it is part of the key, so distinct writes to one URL stay apart.
 *
 * A fault that demands a restart (`resyncRequired`, `syncStateNotFound`) forbids the one later
 * success identity would look for, a re-request of the rejected link. Such a request is satisfied
 * instead by a later usable response anywhere in the same listing (`listing_key`).
 *
 * Memory: one entry per identity that completed cleanly (to recognise a repeat), plus one per
 * pending faulted request; both are reported as counts, never as raw keys.
 */
import { classify_attempt } from './fault-knowledge.mjs';
import { fault_applied } from './traffic-aggregates.mjs';
import { bump, ranked_counts } from './number-summary.mjs';

const EXAMPLE_LIMIT = 5;
const RESTART_DEMANDING_FAULTS = new Set(['delta_resync_410', 'delta_token_expired']);
const RESTART_DEMANDING_CODES = new Set(['resyncRequired', 'syncStateNotFound']);

/** True when the server (real or injected) told the client its cursor is no longer valid. */
export function demands_restart(a) {
  if (fault_applied(a) && RESTART_DEMANDING_FAULTS.has(a.fault_id)) return true;
  return a.status === 410 || RESTART_DEMANDING_CODES.has(a.graph_error);
}

function add_example(list, shape_key) {
  if (list.length < EXAMPLE_LIMIT && !list.includes(shape_key)) list.push(shape_key);
}

/** Shape, with the page ordinal when the journal records one, for verdict examples. */
export function page_label(a) {
  return a.page === null || a.page === undefined ? a.shape_key : `${a.shape_key} (page ${a.page})`;
}

/** The listing an attempt reads; older journals fall back to narrower keys. */
function listing_of(a) {
  return a.listing_key ?? a.base_key ?? a.identity_key ?? a.url_key;
}

function refetch_kind(kind) {
  return kind === 'download' || kind === 'delta' ? kind : 'read';
}

/** Empty tracking state: completed identities, pending cursors and unsatisfied faults. */
function create_tracker_state() {
  return {
    completed: new Set(),
    refetch: new Map(),
    cursor_pending: new Map(),
    resume: {
      faulted: 0,
      resumed_same_page: 0,
      rejected_link_reused: 0,
      restart_demanded: 0,
      restart_undemanded: 0,
      other_token_demanded: 0,
      other_token_undemanded: 0,
      abandoned: 0,
      examples: [],
    },
    unsatisfied: new Map(),
    // Listing -> keys in `unsatisfied` whose fault demanded a restart of that listing.
    awaiting_restart: new Map(),
    satisfied_by_restart: 0,
    keyed_by_identity: 0,
  };
}

// Current journals put the page ordinal into identity_key, so identity alone separates pages.
// Journals without `page` collapsed every page of a listing into one identity; for those a
// paged request is keyed by its exact URL instead, or page two would read as a re-fetch of one.
function track_refetch(state, a, identity, cls) {
  if (a.method !== 'GET') return;
  const key = a.cursor && a.page === undefined ? `page:${a.url_key}` : identity;
  if (state.completed.has(key)) {
    // Count a re-fetch once: its own retries are not further duplicates, so the identity is
    // forgotten until this re-fetch completes again.
    state.completed.delete(key);
    const kind = refetch_kind(a.kind);
    if (!state.refetch.has(kind)) state.refetch.set(kind, { kind, extra_fetches: 0, examples: [] });
    const entry = state.refetch.get(kind);
    entry.extra_fetches += 1;
    add_example(entry.examples, a.shape_key);
  }
  if (cls === 'clean' && !fault_applied(a)) state.completed.add(key);
}

/** Settles a pending faulted page of a listing by what the client asked for next. */
function resolve_cursor(state, a, key) {
  const { resume } = state;
  const pending = state.cursor_pending.get(key);
  if (!pending) return;
  state.cursor_pending.delete(key);
  if (a.url_key === pending.url_key) {
    // After a restart demand the link is dead: asking for it again is not a resume.
    if (!pending.demanded) resume.resumed_same_page += 1;
    else {
      resume.rejected_link_reused += 1;
      add_example(resume.examples, pending.label);
    }
    return;
  }
  const outcome = a.cursor === null ? 'restart' : 'other_token';
  resume[`${outcome}_${pending.demanded ? 'demanded' : 'undemanded'}`] += 1;
  if (!pending.demanded) add_example(resume.examples, pending.label);
}

// Pages of one listing are followed by `listing_key`: a restart (cursor null, page one again,
// perhaps another URL form) has a different identity_key than the faulted page but the same
// listing. Older journals fall back to base_key, then to identity_key, which then spans pages.
function track_cursor(state, a, cls) {
  if (a.cursor === undefined) return;
  const listing = listing_of(a);
  resolve_cursor(state, a, listing);
  if (!a.cursor || !fault_applied(a) || cls !== 'failure') return;
  state.resume.faulted += 1;
  state.cursor_pending.set(listing, {
    url_key: a.url_key,
    label: page_label(a),
    demanded: demands_restart(a),
  });
}

/** Notes that the unsatisfied request `key` waits for a restart of `listing`. */
function await_restart(state, listing, key) {
  if (!state.awaiting_restart.has(listing)) state.awaiting_restart.set(listing, new Set());
  state.awaiting_restart.get(listing).add(key);
}

// A usable response in a listing is the restart that every restart-demanding fault on it asked for.
function satisfy_restarted(state, listing) {
  const keys = state.awaiting_restart.get(listing);
  if (!keys) return;
  state.awaiting_restart.delete(listing);
  for (const key of keys) if (state.unsatisfied.delete(key)) state.satisfied_by_restart += 1;
}

/** Marks a faulted request unsatisfied until a usable response for it, or its restart, arrives. */
function track_satisfaction(state, a, key, cls) {
  if (cls !== 'failure') {
    state.unsatisfied.delete(key);
    satisfy_restarted(state, listing_of(a));
    return;
  }
  if (fault_applied(a) && !state.unsatisfied.has(key)) {
    state.unsatisfied.set(key, { label: page_label(a), fault_id: a.fault_id, service: a.service });
    if (demands_restart(a)) await_restart(state, listing_of(a), key);
  }
}

/** Feeds one attempt to the re-fetch, cursor and satisfaction trackers. */
function track_attempt(state, a) {
  // Identity plus body digest, so a later different $batch does not "satisfy" a failed one.
  const key = a.identity_group;
  if (a.identity_key) state.keyed_by_identity += 1;
  const cls = classify_attempt(a);
  track_refetch(state, a, key, cls);
  track_cursor(state, a, cls);
  track_satisfaction(state, a, key, cls);
}

/** The finished identity analysis; pages still pending count as abandoned. */
function finish_tracking(state) {
  const { resume, unsatisfied } = state;
  resume.abandoned = state.cursor_pending.size;
  const faults = new Map();
  const examples = [];
  for (const u of unsatisfied.values()) {
    bump(faults, u.fault_id);
    add_example(examples, u.label);
  }
  return {
    keyed_by_identity: state.keyed_by_identity,
    refetch: [...state.refetch.values()].sort((x, y) => y.extra_fetches - x.extra_fetches),
    resume,
    unsatisfied: {
      count: unsatisfied.size,
      satisfied_by_restart: state.satisfied_by_restart,
      by_fault: ranked_counts(faults),
      examples,
    },
  };
}

/** Creates the identity tracker; feed attempts in arrival order. */
export function create_identity_tracker() {
  const state = create_tracker_state();
  return {
    add: (a) => track_attempt(state, a),
    finish: () => finish_tracking(state),
  };
}
