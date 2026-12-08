import { describe, expect, it } from 'vitest';
import { EXCHANGE_MAILBOX_RATE_LIMITS } from '@/adapters/exchange-mailbox-rate-limits';

/**
 * Issue #1044. The owner rate limiter in core takes its limits as a parameter, and `bind_outlook`
 * passes these. They are the values the limiter defaulted to when it read the Exchange limits itself.
 */
describe('EXCHANGE_MAILBOX_RATE_LIMITS', () => {
  it('paces each mailbox to 9,600 requests per 10 minutes and 4 in flight', () => {
    expect(EXCHANGE_MAILBOX_RATE_LIMITS).toEqual({
      window_ms: 600_000,
      window_capacity: 9_600,
      max_concurrent_requests: 4,
    });
  });

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(EXCHANGE_MAILBOX_RATE_LIMITS)).toBe(true);
  });
});
