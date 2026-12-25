import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAILBOX_CONNECTOR_TOKEN } from '@wisecom/atlas-types';
import type { AtlasInstanceConfig } from '@wisecom/atlas-types';
import type { MailboxConnector } from '@wisecom/atlas-types/ports/outlook/connector.port';
import { GraphMailboxConnector } from '@wisecom/atlas-outlook';
import { create_container_from_config } from '@/container';
import { normalize_config } from '@/instance-lifecycle/instance-config';
import { create_disposer } from '@/instance-lifecycle/instance-disposal';
import { create_tenant, with_restore_side } from '@/restore-target/target-tenant';

const config: AtlasInstanceConfig = {
  tenantId: randomUUID(),
  clientId: randomUUID(),
  clientSecret: '<redacted>',
  s3Endpoint: 'http://localhost:9000',
  s3AccessKey: '<redacted>',
  s3SecretKey: '<redacted>',
  encryptionPassphrase: '<redacted>'.repeat(2),
};

/** Asks the real container's paced connector for one mailbox, with only the Graph call stubbed. */
async function read_mailbox(container: { get<T>(token: symbol): T }): Promise<void> {
  const connector = container.get<MailboxConnector>(MAILBOX_CONNECTOR_TOKEN);
  await connector.mailbox_exists({ tenant_id: config.tenantId, mailbox_id: randomUUID() });
}

describe('request-window timers across the SDK lifecycle (issue #1136)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.spyOn(GraphMailboxConnector.prototype, 'mailbox_exists').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('dispose clears them, and a second dispose is a no-op', async () => {
    const container = create_container_from_config(normalize_config(config));
    const dispose = create_disposer(container);
    await read_mailbox(container);
    expect(vi.getTimerCount()).toBe(1);

    await dispose();
    await dispose();

    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['resolves', 'throws'])('a cross-tenant restore that %s leaves none', async (ending) => {
    const source = create_container_from_config(normalize_config(config));
    const target_tenant = create_tenant({
      tenantId: randomUUID(),
      clientId: randomUUID(),
      clientSecret: '<redacted>',
    });
    const baseline = vi.getTimerCount();

    await with_restore_side(
      source,
      target_tenant,
      'target-id',
      'outlook.restore()',
      async (side) => {
        await read_mailbox(side.container);
        expect(vi.getTimerCount()).toBe(baseline + 1);
        if (ending === 'throws') throw new Error('restore failed');
      },
    ).catch((err: Error) => expect(err.message).toBe('restore failed'));

    expect(vi.getTimerCount()).toBe(baseline);
  });
});
