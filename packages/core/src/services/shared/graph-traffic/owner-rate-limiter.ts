/**
 * Composes SlidingWindowLimiter + ConcurrencySemaphore into a single per-owner pacer. Each owner
 * (a mailbox, for the Outlook connector) gets its own sliding window and semaphore, sized by the
 * `OwnerRateLimits` the caller passes in, so the limiter carries no workload's service limits.
 *
 * Pacing only. The owner cooldown a 429 raises is waited out by the connector before it calls
 * `acquire`, because that wait counts against the call's retry budget and these do not (issue #884).
 */

import {
  SlidingWindowLimiter,
  window_shut_down_error,
} from '@/services/shared/graph-traffic/sliding-window-limiter';
import { ConcurrencySemaphore } from '@/services/shared/concurrency-semaphore';

/** Granularity at which the request window slides; a pacing detail, not a service limit. */
const WINDOW_SLIDE_MS = 1_000;

/** The request window and concurrency an owner rate limiter enforces for each owner. */
export interface OwnerRateLimits {
  /** Length of the sliding request window, in milliseconds. A multiple of one second. */
  readonly window_ms: number;
  /** Requests admitted per owner within one window. */
  readonly window_capacity: number;
  /** Requests per owner allowed in flight at once. */
  readonly max_concurrent_requests: number;
}

export interface OwnerRateLimiter {
  /**
   * Takes `cost` request-window tokens, then a concurrency slot. Rejects as soon as `signal` fires,
   * holding no slot, so a cancelled run stops waiting at once (issue #874).
   */
  acquire(cost?: number, signal?: AbortSignal): Promise<void>;
  /**
   * Takes `cost` request-window tokens and no concurrency slot, for a further request sent under a
   * slot the caller already holds: the next page of a listing, or a retry. Graph counts each of
   * them against the owner. Rejects as soon as `signal` fires.
   */
  charge(cost?: number, signal?: AbortSignal): Promise<void>;
  release(): void;
  /** Stops a caller parked on the request window from keeping the process alive. */
  release_process_hold(): void;
  /** Stops the window timer. Every caller still waiting, and every later one, is rejected. */
  shutdown(): void;
}

export class DefaultOwnerRateLimiter implements OwnerRateLimiter {
  private readonly _window: SlidingWindowLimiter;
  private readonly _semaphore: ConcurrencySemaphore;

  constructor(limits: OwnerRateLimits) {
    this._window = new SlidingWindowLimiter(
      limits.window_ms,
      WINDOW_SLIDE_MS,
      limits.window_capacity,
    );
    this._semaphore = new ConcurrencySemaphore(limits.max_concurrent_requests);
  }

  /**
   * Acquires window tokens, then a concurrency slot; either wait ends when `signal` fires. Tokens
   * taken before a cancelled slot wait are returned, since that request is never sent. A caller
   * that gets its slot after `shutdown()` passes it on and is rejected.
   */
  async acquire(cost = 1, signal?: AbortSignal): Promise<void> {
    const grant = await this._window.acquire(cost, signal);
    try {
      await this._semaphore.acquire(signal);
    } catch (err) {
      this._window.refund(grant);
      throw err;
    }
    if (this._window.is_shut_down) {
      this._semaphore.release();
      throw window_shut_down_error();
    }
  }

  /** Takes window tokens only; the caller already holds the slot its request is sent under. */
  async charge(cost = 1, signal?: AbortSignal): Promise<void> {
    await this._window.acquire(cost, signal);
  }

  /** Releases one concurrency slot. Must be called after the Graph request completes. */
  release(): void {
    this._semaphore.release();
  }

  /** Lets the process exit with callers still parked on the window; for once the run has ended. */
  release_process_hold(): void {
    this._window.release_process_hold();
  }

  /** Shuts the request window down; see {@link SlidingWindowLimiter.shutdown}. */
  shutdown(): void {
    this._window.shutdown();
  }
}

export interface OwnerRateLimiterFactory {
  create(): OwnerRateLimiter;
  /** Releases the process hold of every limiter, created now or later. */
  release_process_hold(): void;
  /** Shuts down every limiter, created now or later. */
  shutdown_all(): void;
}

export class DefaultOwnerRateLimiterFactory implements OwnerRateLimiterFactory {
  private readonly _limits: OwnerRateLimits;
  private readonly _created: OwnerRateLimiter[] = [];
  private _holds_process = true;
  private _shut_down = false;

  constructor(limits: OwnerRateLimits) {
    this._limits = limits;
  }

  /** Creates a new per-owner rate limiter with the factory's limits. */
  create(): OwnerRateLimiter {
    const limiter = new DefaultOwnerRateLimiter(this._limits);
    if (this._shut_down) {
      limiter.shutdown();
      return limiter;
    }
    if (!this._holds_process) limiter.release_process_hold();
    this._created.push(limiter);
    return limiter;
  }

  /**
   * Stops every limiter's window, created now or later, from keeping the process alive. For once
   * the run has ended; see {@link SlidingWindowLimiter.release_process_hold}.
   */
  release_process_hold(): void {
    this._holds_process = false;
    for (const limiter of this._created) limiter.release_process_hold();
  }

  /**
   * Shuts down every limiter. One created later is shut down at once, so an operation that outlives
   * its instance cannot start a new window timer (issue #1136).
   */
  shutdown_all(): void {
    this._shut_down = true;
    for (const limiter of this._created) {
      limiter.shutdown();
    }
    this._created.length = 0;
  }
}
