/**
 * Per-mailbox pacing for the Outlook connector, derived from the Exchange Online service limit of
 * 10,000 requests per 10-minute window and 4 concurrent requests per app per mailbox. The window
 * admits 96% of the published limit (9,600) to leave headroom below it.
 *
 * @see https://learn.microsoft.com/en-us/graph/throttling-limits#outlook-service-limits
 */

import { GRAPH_SERVICE_LIMITS } from '@wisecom/atlas-types';
import type { OwnerRateLimits } from '@wisecom/atlas-core/services/shared/graph-traffic/owner-rate-limiter';

const EXCHANGE_WINDOW_HEADROOM = 0.96;

/** Request window and concurrency each mailbox is paced to, from `GRAPH_SERVICE_LIMITS.outlook`. */
export const EXCHANGE_MAILBOX_RATE_LIMITS: OwnerRateLimits = Object.freeze({
  window_ms: GRAPH_SERVICE_LIMITS.outlook.window_duration_ms,
  window_capacity: Math.floor(
    GRAPH_SERVICE_LIMITS.outlook.requests_per_window * EXCHANGE_WINDOW_HEADROOM,
  ),
  max_concurrent_requests: GRAPH_SERVICE_LIMITS.outlook.max_concurrent_requests,
});
