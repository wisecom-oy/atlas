import 'reflect-metadata';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAILBOX_CONNECTOR_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  THROTTLE_COORDINATOR_TOKEN,
} from '@wisecom/atlas-types';
import type { MailboxConnector } from '@wisecom/atlas-types/ports/outlook/connector.port';
import { InProcessThrottleCoordinator } from '@wisecom/atlas-core/services/shared/graph-traffic/in-process-throttle-coordinator';
import { GraphMailboxConnector } from '@/adapters/graph-mailbox-connector.adapter';
import { EXCHANGE_MAILBOX_RATE_LIMITS } from '@/adapters/exchange-mailbox-rate-limits';
import { bind_outlook } from '@/container';

const MAILBOX = { tenant_id: 'tenant-a', mailbox_id: 'mailbox-a' };

/** The production bindings, with only the Graph-backed connector replaced by a recorder. */
function outlook_container(): {
  container: Container;
  throttle: InProcessThrottleCoordinator;
  sent: string[];
} {
  const sent: string[] = [];
  const container = new Container();
  const throttle = new InProcessThrottleCoordinator();
  container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue({});
  container
    .bind(THROTTLE_COORDINATOR_TOKEN)
    .toConstantValue(throttle)
    .onDeactivation(() => throttle.clear());
  bind_outlook(container);
  container.rebind(GraphMailboxConnector).toConstantValue({
    fetch_message: async (_mailbox: unknown, id: string) => void sent.push(id),
    fetch_extended_properties: async (_mailbox: unknown, ids: string[]) => void sent.push(ids[0]!),
  } as unknown as GraphMailboxConnector);
  return { container, throttle, sent };
}

/** Spends the mailbox's whole request window in one call. */
async function spend_window(connector: MailboxConnector): Promise<void> {
  const ids = new Array<string>(EXCHANGE_MAILBOX_RATE_LIMITS.window_capacity).fill('batch');
  await connector.fetch_extended_properties!(MAILBOX, ids);
}

describe('disposing a container with Outlook bindings (issue #1136)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('clears the request-window timer of every mailbox it read', async () => {
    const { container } = outlook_container();
    const connector = container.get<MailboxConnector>(MAILBOX_CONNECTOR_TOKEN);
    await connector.fetch_message(MAILBOX, 'm1');
    await connector.fetch_message({ ...MAILBOX, mailbox_id: 'mailbox-b' }, 'm2');
    expect(vi.getTimerCount()).toBe(2);

    await container.unbindAllAsync();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a request parked on the window and never sends it', async () => {
    const { container, sent } = outlook_container();
    const connector = container.get<MailboxConnector>(MAILBOX_CONNECTOR_TOKEN);
    await spend_window(connector);
    const parked = connector.fetch_message(MAILBOX, 'parked');
    const outcome = expect(parked).rejects.toThrow('The run was cancelled');
    await vi.advanceTimersByTimeAsync(0);

    await container.unbindAllAsync();
    await outcome;
    await vi.advanceTimersByTimeAsync(2 * EXCHANGE_MAILBOX_RATE_LIMITS.window_ms);

    expect(sent).toEqual(['batch']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not send a request the cleared throttle cooldown lets go', async () => {
    const { container, throttle, sent } = outlook_container();
    const connector = container.get<MailboxConnector>(MAILBOX_CONNECTOR_TOKEN);
    throttle.raise('outlook', 60_000, { ownerId: MAILBOX.mailbox_id });
    const outcome = expect(connector.fetch_message(MAILBOX, 'cooling')).rejects.toThrow(
      'The run was cancelled',
    );
    await vi.advanceTimersByTimeAsync(0);

    await container.unbindAllAsync();
    await outcome;

    expect(sent).toEqual([]);
  });

  it('starts no timer for a request made after the dispose', async () => {
    const { container, sent } = outlook_container();
    const connector = container.get<MailboxConnector>(MAILBOX_CONNECTOR_TOKEN);

    await container.unbindAllAsync();

    await expect(connector.fetch_message(MAILBOX, 'late')).rejects.toThrow('shut down');
    expect(sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not build a connector that was never used', async () => {
    const { container } = outlook_container();
    const inner = vi.fn();
    container.onActivation(MAILBOX_CONNECTOR_TOKEN, (_context, connector) => {
      inner();
      return connector;
    });

    await container.unbindAllAsync();

    expect(inner).not.toHaveBeenCalled();
  });
});
