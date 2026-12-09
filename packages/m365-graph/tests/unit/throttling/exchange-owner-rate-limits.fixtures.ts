import { GRAPH_SERVICE_LIMITS } from '@wisecom/atlas-types';
import type { OwnerRateLimits } from '@wisecom/atlas-core/services/shared/graph-traffic/owner-rate-limiter';

/**
 * The limits `bind_outlook` paces each mailbox to (`EXCHANGE_MAILBOX_RATE_LIMITS` in the outlook
 * package, which this package cannot import), so the connector is tested at production pacing.
 */
export const EXCHANGE_OWNER_RATE_LIMITS: OwnerRateLimits = Object.freeze({
  window_ms: GRAPH_SERVICE_LIMITS.outlook.window_duration_ms,
  window_capacity: Math.floor(GRAPH_SERVICE_LIMITS.outlook.requests_per_window * 0.96),
  max_concurrent_requests: GRAPH_SERVICE_LIMITS.outlook.max_concurrent_requests,
});

/** Exchange limits with each given field replaced; a field left undefined keeps its Exchange value. */
export function exchange_limits_with(overrides: {
  readonly [K in keyof OwnerRateLimits]?: number | undefined;
}): OwnerRateLimits {
  return {
    window_ms: overrides.window_ms ?? EXCHANGE_OWNER_RATE_LIMITS.window_ms,
    window_capacity: overrides.window_capacity ?? EXCHANGE_OWNER_RATE_LIMITS.window_capacity,
    max_concurrent_requests:
      overrides.max_concurrent_requests ?? EXCHANGE_OWNER_RATE_LIMITS.max_concurrent_requests,
  };
}
