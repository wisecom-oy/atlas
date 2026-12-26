import { describe, expect, it, vi } from 'vitest';
import type { MailboxConnector } from '@wisecom/atlas-types/ports/outlook/connector.port';
import { RateLimitedGraphConnector } from '@/throttling/rate-limited-graph-connector.adapter';
import { InProcessThrottleCoordinator } from '@wisecom/atlas-core/services/shared/graph-traffic/in-process-throttle-coordinator';
import { DefaultOwnerRateLimiterFactory } from '@wisecom/atlas-core/services/shared/graph-traffic/owner-rate-limiter';
import { EXCHANGE_OWNER_RATE_LIMITS } from './exchange-owner-rate-limits.fixtures';
import { logger } from '@wisecom/atlas-core/utils/logger';

function wrap(inner: MailboxConnector): RateLimitedGraphConnector {
  const throttle = new InProcessThrottleCoordinator();
  return new RateLimitedGraphConnector(
    inner,
    new DefaultOwnerRateLimiterFactory(EXCHANGE_OWNER_RATE_LIMITS),
    throttle,
  );
}

/**
 * Issue #455. The decorator's `list_mail_folders` took two parameters, which still satisfies the
 * port, so TypeScript accepted it while it dropped every folder option on the way to Graph:
 * `--include-recoverable-items` captured nothing, `--exclude-junk` kept Junk Email, and pruned
 * folders were never recorded in `excluded_folders`.
 */
describe('RateLimitedGraphConnector.list_mail_folders', () => {
  it('forwards the folder options to the inner connector unchanged', async () => {
    const list_mail_folders = vi.fn(async () => []);
    const connector = wrap({ list_mail_folders } as unknown as MailboxConnector);
    const options = { exclude_junk: true, include_recoverable_items: true, on_excluded: vi.fn() };

    await connector.list_mail_folders({ tenant_id: 't', mailbox_id: 'o' }, options);

    expect(list_mail_folders).toHaveBeenCalledWith({ tenant_id: 't', mailbox_id: 'o' }, options);
    connector.shutdown();
  });
});

/**
 * Issue #513. A connector that cannot read reactions used to drop them without a word, so a
 * misconfigured connector looked like a mailbox nobody reacts in.
 */
describe('RateLimitedGraphConnector.fetch_extended_properties', () => {
  it('says once that reactions are not captured when the inner connector cannot read them', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const connector = wrap({} as MailboxConnector);

    await expect(
      connector.fetch_extended_properties({ tenant_id: 't', mailbox_id: 'o' }, ['m1']),
    ).resolves.toBeUndefined();
    await connector.fetch_extended_properties({ tenant_id: 't', mailbox_id: 'o' }, ['m2']);

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('reactions'));
    warn.mockRestore();
    connector.shutdown();
  });
});

/**
 * Issue #1161. The probe is asked for by a call that still holds a concurrency slot, so with every
 * slot of the mailbox taken by failing calls it must not wait for one.
 */
describe('RateLimitedGraphConnector.probe_availability', () => {
  it('reaches Graph while every concurrency slot of the mailbox is held', async () => {
    const probe_availability = vi.fn(async () => undefined);
    const holding = Promise.withResolvers<Buffer>();
    const connector = wrap({
      probe_availability,
      fetch_mime: () => holding.promise,
    } as unknown as MailboxConnector);
    const mailbox = { tenant_id: 't', mailbox_id: 'o' };
    const held = Array.from({ length: 8 }, (_, i) => connector.fetch_mime(mailbox, `m${i}`));

    await connector.probe_availability(mailbox);

    expect(probe_availability).toHaveBeenCalledWith(mailbox);
    holding.resolve(Buffer.from('x'));
    await Promise.all(held);
    connector.shutdown();
  });

  it('rejects when the inner connector has no probe, so a spent budget stays an outage', async () => {
    const connector = wrap({} as MailboxConnector);

    await expect(connector.probe_availability({ tenant_id: 't', mailbox_id: 'o' })).rejects.toThrow(
      'no probe',
    );
    connector.shutdown();
  });
});
