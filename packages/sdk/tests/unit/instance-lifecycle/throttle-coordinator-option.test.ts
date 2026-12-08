import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigError,
  MAILBOX_DISCOVERY_TOKEN,
  ONEDRIVE_BACKUP_USE_CASE_TOKEN,
  ONEDRIVE_CONNECTOR_TOKEN,
  RESTORE_CONNECTOR_TOKEN,
  SHAREPOINT_BACKUP_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  THROTTLE_COORDINATOR_TOKEN,
} from '@wisecom/atlas-types';
import type { AtlasInstanceConfig, ThrottleCoordinator } from '@wisecom/atlas-types';
import { get_active_throttle } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { InProcessThrottleCoordinator } from '@wisecom/atlas-core/services/shared/graph-traffic/in-process-throttle-coordinator';
import { GRAPH_IDENTITY_RESOLVER_TOKEN } from '@wisecom/atlas-core';
import { createAtlasInstance } from '@/instance-lifecycle/atlas-instance.adapter';
import { create_container_from_config } from '@/container';
import { normalize_config } from '@/instance-lifecycle/instance-config';

const config: AtlasInstanceConfig = {
  tenantId: randomUUID(),
  clientId: randomUUID(),
  clientSecret: '<redacted>',
  s3Endpoint: 'http://localhost:9000',
  s3AccessKey: '<redacted>',
  s3SecretKey: '<redacted>',
  encryptionPassphrase: '<redacted>'.repeat(2),
};

const host: ThrottleCoordinator = { wait: async () => undefined, raise: () => undefined };

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Calls `method` on a connector resolved from the container, with the real Graph method replaced
 * by one that records the throttle context it ran under.
 */
async function throttle_seen_by(token: symbol, method: string, coordinator?: ThrottleCoordinator) {
  const container = create_container_from_config(normalize_config(config), coordinator);
  const bound = container.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN);
  const connector = container.get<Record<string, (...args: unknown[]) => Promise<unknown>>>(token);
  let seen: ReturnType<typeof get_active_throttle>;
  vi.spyOn(Object.getPrototypeOf(connector), method).mockImplementation(async () => {
    seen = get_active_throttle();
    return [];
  });
  await connector[method]!('tenant');
  return { uses_bound_coordinator: seen?.coordinator === bound, pool: seen?.pool };
}

describe('throttleCoordinator instance option (#551)', () => {
  it('binds the host coordinator, wrapped to fail open, in place of the default', async () => {
    const wait = vi.fn(async () => undefined);
    const container = create_container_from_config(normalize_config(config), { ...host, wait });
    const bound = container.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN);

    expect(bound).not.toBeInstanceOf(InProcessThrottleCoordinator);
    await bound.wait('outlook');
    expect(wait).toHaveBeenCalledWith('outlook');
  });

  it('defaults to an in-process coordinator', () => {
    const container = create_container_from_config(normalize_config(config));

    expect(container.get(THROTTLE_COORDINATOR_TOKEN)).toBeInstanceOf(InProcessThrottleCoordinator);
  });

  it('runs OneDrive and SharePoint connector calls under it, on the drive pool', async () => {
    await expect(throttle_seen_by(ONEDRIVE_CONNECTOR_TOKEN, 'list_drives', host)).resolves.toEqual({
      uses_bound_coordinator: true,
      pool: 'sharepoint_onedrive',
    });
    await expect(throttle_seen_by(SHAREPOINT_CONNECTOR_TOKEN, 'list_sites', host)).resolves.toEqual(
      { uses_bound_coordinator: true, pool: 'sharepoint_onedrive' },
    );
  });

  it('runs OneDrive and SharePoint backups under it, so their large-file transfers see it', async () => {
    // Large-file downloads run inside the backup service, outside any connector call (#571).
    await expect(
      throttle_seen_by(ONEDRIVE_BACKUP_USE_CASE_TOKEN, 'backup_onedrive', host),
    ).resolves.toEqual({ uses_bound_coordinator: true, pool: 'sharepoint_onedrive' });
    await expect(
      throttle_seen_by(SHAREPOINT_BACKUP_USE_CASE_TOKEN, 'backup_site', host),
    ).resolves.toEqual({ uses_bound_coordinator: true, pool: 'sharepoint_onedrive' });
  });

  it('runs Outlook restore connector calls under it, on the Outlook pool', async () => {
    await expect(
      throttle_seen_by(RESTORE_CONNECTOR_TOKEN, 'create_mail_folder', host),
    ).resolves.toEqual({ uses_bound_coordinator: true, pool: 'outlook' });
  });

  it('runs mailbox discovery and uncached identity resolution under it, on the identity pool', async () => {
    await expect(
      throttle_seen_by(MAILBOX_DISCOVERY_TOKEN, 'list_tenant_mailboxes', host),
    ).resolves.toEqual({ uses_bound_coordinator: true, pool: 'identity' });
    await expect(
      throttle_seen_by(GRAPH_IDENTITY_RESOLVER_TOKEN, 'resolve_by_object_id', host),
    ).resolves.toEqual({ uses_bound_coordinator: true, pool: 'identity' });
  });

  it('clears a default coordinator when the container is torn down, but not a host one', async () => {
    const own = create_container_from_config(normalize_config(config));
    const coordinator = own.get<InProcessThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN);
    coordinator.raise('outlook', 60_000);
    const released = coordinator.wait('outlook');

    await own.unbindAllAsync();

    await expect(released).resolves.toBeUndefined();
    expect(coordinator.is_cooling('outlook')).toBe(false);

    const shared = { ...host, raise: vi.fn(), wait: vi.fn() };
    const clear = vi.fn();
    const host_with_clear = { ...shared, clear } as ThrottleCoordinator;
    const with_host = create_container_from_config(normalize_config(config), host_with_clear);
    await with_host.unbindAllAsync();
    expect(clear).not.toHaveBeenCalled();
  });

  it('rejects a coordinator without wait and raise', () => {
    const bad = { wait: async () => undefined } as unknown as ThrottleCoordinator;

    expect(() => createAtlasInstance({ ...config, throttleCoordinator: bad })).toThrow(ConfigError);
  });
});
