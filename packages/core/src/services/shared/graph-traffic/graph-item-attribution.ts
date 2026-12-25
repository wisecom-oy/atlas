import { AsyncLocalStorage } from 'node:async_hooks';
import {
  AtlasError,
  AuthError,
  GraphAccessRefusedError,
  GraphUnavailableError,
  MissingGraphPermissionsError,
  ThrottledError,
} from '@wisecom/atlas-types';
import type { AvailabilityProbeConnector } from '@wisecom/atlas-types';

/**
 * Tells a Graph failure that belongs to one item from one that belongs to the whole run, by asking
 * Graph one cheap question about the same mailbox, drive, site or team (issue #1161).
 */

/** One cheap Graph read of what the run backs up. Resolves when Graph answers it with a success. */
export type GraphAvailabilityProbe = () => Promise<unknown>;

/** The probe `connector` offers for `target`, or undefined when it has none. */
export function availability_probe_of<Target>(
  connector: AvailabilityProbeConnector<Target>,
  target: Target,
): GraphAvailabilityProbe | undefined {
  if (!connector.probe_availability) return undefined;
  return async () => connector.probe_availability?.(target);
}

/**
 * Wall-clock time, in ms, a run may spend waiting on failing items after its first one. It equals
 * one retry budget (`RETRY_BUDGET_MS` in `graph-cooldown-wait.ts`). Past it a failure counts as an
 * outage again, so many failing items cost a run at most about one budget more than an outage does.
 */
export const ITEM_FAILURE_ALLOWANCE_MS = 24 * 60_000;

/** How long a successful probe answers for the next refused item, so refusals do not each cost one. */
const PROBE_SUCCESS_REUSE_MS = 60_000;

/** `reached`: Graph answered 2xx. `refused`: it answered something else. `unavailable`: neither. */
type ProbeAnswer = 'reached' | 'refused' | 'unavailable';

/**
 * A call that spent its retries while Graph kept answering other calls of the run, so the item it
 * addressed is at fault. It keeps the class, name and code of `GraphUnavailableError`, but
 * `is_graph_outage` is false for it: it fails one item, not the run.
 */
export class GraphItemUnavailableError extends GraphUnavailableError {
  constructor(failure: GraphUnavailableError) {
    super(
      `${failure.message}. Graph answered another request meanwhile, so only this item failed`,
      { retries: failure.retries, elapsed_ms: failure.elapsed_ms },
      {
        status_code: failure.status_code,
        graph_code: failure.graph_code,
        cause: failure.cause ?? failure,
      },
    );
    this.name = 'GraphUnavailableError';
  }
}

/** True for a call that spent its retries on one item while Graph answered other calls. */
export function is_item_unavailable(err: unknown): err is GraphItemUnavailableError {
  return err instanceof GraphItemUnavailableError;
}

/** What one backup run knows about its failing items, and the probe that tells them apart. */
export class GraphItemAttribution {
  private _pending: Promise<ProbeAnswer> | undefined;
  private _reached_at: number | undefined;
  /** When the last item failure was recorded, or undefined while no item has failed. */
  private _last_failure_at: number | undefined;
  private _allowance_ms = ITEM_FAILURE_ALLOWANCE_MS;

  constructor(private readonly _probe: GraphAvailabilityProbe) {}

  /** True once an item of the run failed while Graph answered, so the next one is probed early. */
  get has_failed_item(): boolean {
    return this._last_failure_at !== undefined;
  }

  /**
   * The error the failing call ends with: `failure` as its item's own when Graph answers a probe,
   * or `failure` itself, an outage, once the allowance is spent. Undefined when Graph does not
   * answer the probe, so the call spends what is left of its budget.
   */
  async attribute(failure: GraphUnavailableError): Promise<GraphUnavailableError | undefined> {
    if ((await this.ask()) === 'unavailable') return undefined;
    if (!this.charge(failure.elapsed_ms)) return failure;
    return new GraphItemUnavailableError(failure);
  }

  /** True when Graph serves the target itself, now or within the last minute. */
  async target_is_readable(): Promise<boolean> {
    if (this._reached_at !== undefined && Date.now() - this._reached_at < PROBE_SUCCESS_REUSE_MS) {
      return true;
    }
    return (await this.ask()) === 'reached';
  }

  /**
   * Takes the time this failure waited from the allowance, false once it is spent. Failures that
   * waited side by side are charged once, and the run's first one is not charged.
   */
  private charge(elapsed_ms: number): boolean {
    const now = Date.now();
    if (this._last_failure_at !== undefined) {
      this._allowance_ms -= Math.min(elapsed_ms, now - this._last_failure_at);
    }
    this._last_failure_at = now;
    return this._allowance_ms > 0;
  }

  /** Sends the probe, or joins the one in flight. */
  private ask(): Promise<ProbeAnswer> {
    this._pending ??= this.send().finally(() => (this._pending = undefined));
    return this._pending;
  }

  private async send(): Promise<ProbeAnswer> {
    try {
      await _probing.run(true, this._probe);
      this._reached_at = Date.now();
      return 'reached';
    } catch (err) {
      return is_graph_answer(err) ? 'refused' : 'unavailable';
    }
  }
}

const _probing = new AsyncLocalStorage<boolean>();
const _attribution = new AsyncLocalStorage<GraphItemAttribution>();

/** Runs `run` with item failures told from outages by `probe`, or as before when there is none. */
export function run_with_item_attribution<T>(
  probe: GraphAvailabilityProbe | undefined,
  run: () => T,
): T {
  return probe === undefined ? run() : _attribution.run(new GraphItemAttribution(probe), run);
}

/** The attribution of the current run, or undefined outside one and inside the probe itself. */
export function get_active_item_attribution(): GraphItemAttribution | undefined {
  return is_availability_probe_active() ? undefined : _attribution.getStore();
}

/** True inside the probe, whose Graph call gets one attempt and records no outage. */
export function is_availability_probe_active(): boolean {
  return _probing.getStore() === true;
}

/**
 * Turns a missing-grant refusal met on one item into `GraphAccessRefusedError` when Graph serves the
 * item's mailbox or drive to the same app: the grant is there, so the refusal is the item's own and
 * must not end the run (issue #1161). Returns any other error unchanged, and every error outside a
 * run with a probe, where a missing grant keeps ending the run.
 */
export async function attribute_item_refusal(err: unknown): Promise<unknown> {
  if (!(err instanceof MissingGraphPermissionsError)) return err;
  const readable = await get_active_item_attribution()?.target_is_readable();
  return readable === true ? to_item_refusal(err) : err;
}

/** The refusal of one item, without the advice to grant permissions the app already holds. */
export function to_item_refusal(err: MissingGraphPermissionsError): GraphAccessRefusedError {
  const { status_code, graph_code } = err;
  return new GraphAccessRefusedError(
    `Microsoft Graph refused this item with ${status_code ?? 403} ` +
      `${graph_code ?? 'and no error code'}, while the app has access to the items around it`,
    {},
    'access_refused',
    { status_code, graph_code, cause: err },
  );
}

/** True for an error that carries an answer from Graph, rather than an outage or a rejected token. */
function is_graph_answer(err: unknown): boolean {
  if (err instanceof GraphUnavailableError || err instanceof ThrottledError) return false;
  if (err instanceof MissingGraphPermissionsError) return true;
  if (err instanceof AuthError) return false;
  if (err instanceof AtlasError) return true;
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 401;
}
