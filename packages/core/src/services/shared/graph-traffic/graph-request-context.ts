/**
 * AsyncLocalStorage-based context for Graph API request cost tracking.
 *
 * Each SDK method call creates a fresh GraphRequestCounter and runs the
 * underlying operation inside AsyncLocalStorage.run(). A transport middleware
 * records one entry per HTTP request actually sent, so pagination and retries
 * are counted; connector methods declare what they are doing with
 * run_with_graph_operation() so those requests carry a pool and a label.
 *
 * CLI calls (no counter active) silently produce no cost data.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { GraphRequestCounter } from '@/services/shared/graph-traffic/graph-request-counter';
import type {
  GraphOperation,
  GraphServicePool,
  OperationCost,
  ThrottleCoordinator,
  ThrottleScope,
} from '@wisecom/atlas-types';

const _storage = new AsyncLocalStorage<GraphRequestCounter>();
const _operation = new AsyncLocalStorage<GraphOperation>();
const _throttle = new AsyncLocalStorage<ActiveThrottle>();
const _abort = new AsyncLocalStorage<AbortSignal | undefined>();

/** The coordinator guarding a call, the pool its requests are charged to by default, and the mailbox they target. */
export interface ActiveThrottle {
  readonly coordinator: ThrottleCoordinator;
  readonly pool: GraphServicePool;
  readonly scope?: ThrottleScope | undefined;
}

/**
 * Runs `fn` inside a fresh cost-tracking context and returns both the result
 * and the accumulated OperationCost for the duration of the call.
 *
 * When `fn` rejects, the cost burned before the failure is attached to the
 * thrown error and readable with {@link get_graph_cost}. Failures are the most
 * expensive runs a tenant pays for -- a delta sync that dies on page 400, or a
 * request that spent its whole retry budget against a 429 -- so a scheduler
 * that only reads cost on success re-queues straight into a throttled tenant.
 * The original error is rethrown unchanged, so `instanceof` checks and catch
 * filters on the caller's side keep working.
 */
export async function run_with_cost_tracking<T>(fn: () => Promise<T>): Promise<[T, OperationCost]> {
  const counter = new GraphRequestCounter();
  try {
    const result = await _storage.run(counter, fn);
    return [result, counter.snapshot()];
  } catch (err) {
    attach_graph_cost(err, counter.snapshot());
    throw err;
  }
}

/**
 * Records `cost` on a thrown value. Non-enumerable, so error logging and
 * serialisation are unchanged; skipped for primitives and non-extensible
 * objects, which cannot carry it.
 */
function attach_graph_cost(err: unknown, cost: OperationCost): void {
  if (typeof err !== 'object' || err === null || !Object.isExtensible(err)) return;
  Object.defineProperty(err, 'graph_cost', {
    value: cost,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/**
 * Graph cost burned before `err` was thrown out of a tracked operation, or
 * undefined when the error did not come from one. Nested contexts each attach
 * their own; the value read here is the outermost, i.e. the cost of the call
 * the caller actually made.
 */
export function get_graph_cost(err: unknown): OperationCost | undefined {
  if (typeof err !== 'object' || err === null || !('graph_cost' in err)) return undefined;
  const cost = err.graph_cost;
  return is_operation_cost(cost) ? cost : undefined;
}

/** Checks that an attached value really is a cost snapshot before handing it out. */
function is_operation_cost(value: unknown): value is OperationCost {
  return (
    typeof value === 'object' &&
    value !== null &&
    'requests_total' in value &&
    typeof value.requests_total === 'number'
  );
}

/**
 * Returns the GraphRequestCounter active in the current async context, or
 * undefined if no cost-tracking context is active (e.g. CLI calls).
 */
export function get_active_counter(): GraphRequestCounter | undefined {
  return _storage.getStore();
}

/**
 * Declares what the Graph requests issued inside `fn` are for, so the transport
 * can charge each one to the right pool under a stable label.
 *
 * Scoped rather than recorded: one connector method can issue any number of
 * requests (continuation pages, retried attempts), and all of them belong to
 * this operation. Nested scopes shadow, so an inner declaration wins for the
 * requests it makes.
 */
export function run_with_graph_operation<T>(
  operation: GraphOperation,
  fn: () => Promise<T>,
): Promise<T> {
  return _operation.run(operation, fn);
}

/** The operation the current async context is inside, if any. */
export function get_active_operation(): GraphOperation | undefined {
  return _operation.getStore();
}

/**
 * Publishes the throttle coordinator guarding `fn` so the retry loop deep inside it can reach it
 * without every connector signature carrying it.
 *
 * The coordinator has to be consulted per HTTP attempt, not per logical call. A retry loop is the
 * only layer that sees each attempt, and it sits several adapters below the wrapper that owns the
 * coordinator, so it travels as ambient context for the same reason the request counter does.
 * `pool` is the default for requests that declare no operation of their own. `scope` narrows the
 * cooldown to one mailbox; it applies only to requests that end up on the `outlook` pool.
 */
export function run_with_throttle_coordinator<T>(
  coordinator: ThrottleCoordinator,
  pool: GraphServicePool,
  fn: () => T,
  scope?: ThrottleScope,
): T {
  return _throttle.run({ coordinator, pool, scope }, fn);
}

/**
 * The throttle coordinator guarding the current async context, if any.
 *
 * Absent for calls made outside a coordinated connector. Callers treat undefined as "no
 * throttling coordination in force" and proceed unchanged.
 */
export function get_active_throttle(): ActiveThrottle | undefined {
  return _throttle.getStore();
}

/** The pool a request in this context is charged to: its declared operation's, else the default. */
export function get_active_throttle_pool(): GraphServicePool | undefined {
  return get_active_operation()?.pool ?? _throttle.getStore()?.pool;
}

/**
 * The scope a request in this context is throttled under. `outlook` requests carry a mailbox scope
 * and `teams` requests a team scope, so one hot team or mailbox cannot cool the rest of the tenant.
 * Other pools are metered per tenant by Graph, so a narrower scope would split a shared budget.
 */
export function get_active_throttle_scope(): ThrottleScope | undefined {
  const pool = get_active_throttle_pool();
  return pool === 'outlook' || pool === 'teams' ? _throttle.getStore()?.scope : undefined;
}

/**
 * Hook a caller installs to pace the Graph attempts issued inside its context. `before_attempt`
 * runs before every attempt (including retries) and may wait; `on_throttled` runs on each 429.
 */
export interface RequestPacing {
  before_attempt(signal: AbortSignal | undefined): Promise<void>;
  on_throttled(): void;
}

const _pacing = new AsyncLocalStorage<RequestPacing>();

/** Publishes the pacing hook for the Graph requests issued inside `fn`. */
export function run_with_request_pacing<T>(pacing: RequestPacing, fn: () => T): T {
  return _pacing.run(pacing, fn);
}

/** The pacing hook the current async context runs under, if any. */
export function get_active_request_pacing(): RequestPacing | undefined {
  return _pacing.getStore();
}

/**
 * Publishes the abort signal of the run that issues the Graph calls inside `fn`, so a retry wait or
 * an in-flight request deep inside it can stop as soon as the run is cancelled.
 *
 * Undefined clears the signal for `fn`, so a nested run without one never inherits its caller's
 * signal. Callers without a signal need no branch.
 */
export function run_with_abort_signal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return _abort.run(signal, fn);
}

/** The abort signal of the run the current async context belongs to, if any. */
export function get_active_abort_signal(): AbortSignal | undefined {
  return _abort.getStore();
}

/**
 * True once the run the current async context belongs to has been cancelled. A catch block uses it
 * to tell a Graph call cut short by the run's abort signal from one that failed on its own.
 */
export function is_active_run_cancelled(): boolean {
  return _abort.getStore()?.aborted === true;
}
