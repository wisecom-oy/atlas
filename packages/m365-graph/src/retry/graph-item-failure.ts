import { GraphUnavailableError } from '@wisecom/atlas-types';
import {
  get_active_item_attribution,
  is_availability_probe_active,
  is_item_unavailable,
} from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';

/** How long the probe's one request may take before Graph counts as unavailable. */
const PROBE_TIMEOUT_MS = 30_000;

/**
 * Retries a call makes, about 15 s of backoff, before it is probed once an item of the run has
 * already failed while Graph answered. The first failing item spends its whole budget.
 */
const RETRIES_BEFORE_EARLY_PROBE = 4;

/** How often a call is sent and how long each attempt may take. */
export interface CallEffort {
  readonly max_retries: number;
  readonly timeout_ms: number;
}

/** The effort of a call: as asked for, or one short attempt inside the availability probe. */
export function effort_of_call(max_retries: number, timeout_ms: number): CallEffort {
  if (!is_availability_probe_active()) return { max_retries, timeout_ms };
  return { max_retries: 0, timeout_ms: Math.min(timeout_ms, PROBE_TIMEOUT_MS) };
}

/** Decides, for one Graph call, whether its failure is its item's own or an outage (issue #1161). */
export class ItemFailureCheck {
  private _probed_early = false;

  /**
   * Throws once a call that failed again after `retries` retries is over: with its item's failure
   * when Graph answers the probe, or with the exhausted failure once its budget is `spent`.
   */
  async throw_if_call_ended(
    retries: number,
    spent: boolean,
    describe_failure: () => unknown,
  ): Promise<void> {
    const item_failure = await this.item_failure(retries, spent, describe_failure);
    if (item_failure !== undefined) throw item_failure;
    if (spent) throw describe_failure();
  }

  /**
   * The error to throw for a call that failed again after `retries` retries, or undefined when it
   * should go on, or fail as an outage once `spent`. A call is probed once its budget is
   * spent. After the run's first failing item it is also probed once, early.
   */
  private async item_failure(
    retries: number,
    spent: boolean,
    describe_failure: () => unknown,
  ): Promise<GraphUnavailableError | undefined> {
    const attribution = get_active_item_attribution();
    if (attribution === undefined) return undefined;
    if (!spent) {
      const early = attribution.has_failed_item && retries >= RETRIES_BEFORE_EARLY_PROBE;
      if (!early || this._probed_early) return undefined;
      this._probed_early = true;
    }
    const failure = describe_failure();
    // Throttling is about the client, never one item. An item failure was attributed already.
    if (!(failure instanceof GraphUnavailableError) || is_item_unavailable(failure)) {
      return undefined;
    }
    return await attribution.attribute(failure);
  }
}
