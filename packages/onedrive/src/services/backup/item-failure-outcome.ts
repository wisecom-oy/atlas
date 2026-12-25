import { GraphAccessRefusedError } from '@wisecom/atlas-types';
import {
  attribute_item_refusal,
  is_item_unavailable,
} from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { describe_graph_error, graph_status_of } from '@wisecom/atlas-m365-graph';
import type { DeltaItemOutcome } from '@/services/backup/delta-item-processor';

/**
 * The outcome of an item whose processing threw for a reason of its own (issue #1161): Graph
 * refused this item while it serves the drive, answered it with another 4xx, or kept failing it
 * while it answered other calls. The last says nothing about the file, so it spends no attempt.
 *
 * Rethrows any other error, which ends the drive as before: a missing grant, a rejected
 * token, a Graph outage, or a storage failure.
 */
export async function item_failure_outcome(caught: unknown): Promise<DeltaItemOutcome> {
  const err = await attribute_item_refusal(caught);
  const unavailable = is_item_unavailable(err);
  if (!unavailable && !(err instanceof GraphAccessRefusedError) && !is_answer_about_item(err)) {
    throw caught;
  }
  return {
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    // A Graph SDK error can carry an empty message, with the cause in its status and code only.
    error: err instanceof Error && err.message !== '' ? err.message : describe_graph_error(err),
    consumes_attempt: !unavailable,
  };
}

/** True for a Graph status that is final for the request, other than a rejected token. */
function is_answer_about_item(err: unknown): boolean {
  const status = graph_status_of(err);
  return status !== undefined && status >= 400 && status !== 401;
}
