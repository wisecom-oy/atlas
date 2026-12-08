import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Container } from 'inversify';
import { NotFoundError } from '@wisecom/atlas-types';
import { create_tenant } from '@/target-tenant';
import { create_onedrive_api } from '@/onedrive-api.factory';

const create_container_from_config = vi.hoisted(() => vi.fn());
vi.mock('@/container', () => ({ create_container_from_config }));

const TENANT_ID = 'tenant-source';
const SOURCE_OWNER = '00000000-0000-0000-0000-00000000000a';
const TARGET_OWNER = '00000000-0000-0000-0000-00000000000b';
const TARGET_EMAIL = 'jane.doe@example.com';
const DESTINATION = {
  tenantId: 'contoso.onmicrosoft.com',
  clientId: '00000000-0000-0000-0000-000000000002',
  clientSecret: 'destination-secret-value',
};

/** A container resolving services by their token's description, as the factories ask for them. */
function fake_container(services: Record<string, unknown>): Container {
  return {
    get: (token: symbol) => services[token.description!] ?? {},
    isBound: (token: symbol) => token.description! in services,
    unbindAllAsync: async () => {},
  } as unknown as Container;
}

function graph_404(): Error {
  return Object.assign(new Error('Request_ResourceNotFound'), { statusCode: 404 });
}

function destination_with(target_graph: { resolve_user: ReturnType<typeof vi.fn> }) {
  const target_restore = { restore_onedrive: vi.fn().mockResolvedValue({ snapshot_id: 's' }) };
  create_container_from_config.mockReturnValue(
    fake_container({
      OneDriveRestoreUseCase: target_restore,
      GraphIdentityResolver: target_graph,
    }),
  );
  return target_restore;
}

let source_restore: { restore_onedrive: ReturnType<typeof vi.fn> };
let source_identity: { resolve_user: ReturnType<typeof vi.fn> };
let source: Container;

beforeEach(() => {
  create_container_from_config.mockReset();
  source_restore = { restore_onedrive: vi.fn().mockResolvedValue({ snapshot_id: 'snap-1' }) };
  source_identity = { resolve_user: vi.fn().mockResolvedValue({ object_id: TARGET_OWNER }) };
  source = fake_container({
    AtlasConfig: { tenant_id: TENANT_ID },
    OneDriveRestoreUseCase: source_restore,
    UserIdentityResolver: source_identity,
  });
});

function forwarded_target(restore: { restore_onedrive: ReturnType<typeof vi.fn> }): unknown {
  return (restore.restore_onedrive.mock.calls[0]![2] as { target_owner_id?: string })
    .target_owner_id;
}

describe('onedrive.restore() target resolution (issue #1053)', () => {
  it('resolves a targetOwnerId given as an email to its object ID', async () => {
    await create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
      snapshotId: 'snap-1',
      targetOwnerId: TARGET_EMAIL,
    });

    expect(source_identity.resolve_user).toHaveBeenCalledWith(TENANT_ID, TARGET_EMAIL, {
      purpose: 'microsoft_365',
    });
    expect(forwarded_target(source_restore)).toBe(TARGET_OWNER);
  });

  it('passes an object ID through without a lookup', async () => {
    await create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
      snapshotId: 'snap-1',
      targetOwnerId: TARGET_OWNER,
    });

    expect(source_identity.resolve_user).not.toHaveBeenCalled();
    expect(forwarded_target(source_restore)).toBe(TARGET_OWNER);
  });

  it('sends no lookup for a restore cancelled before it started', async () => {
    const controller = new AbortController();
    controller.abort();

    await create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
      snapshotId: 'snap-1',
      targetOwnerId: TARGET_EMAIL,
      signal: controller.signal,
    });

    expect(source_identity.resolve_user).not.toHaveBeenCalled();
  });

  it('reports a target the identity resolver cannot find as NotFoundError naming it', async () => {
    source_identity.resolve_user.mockRejectedValue(
      new NotFoundError(`Cannot resolve "${TARGET_EMAIL}": user not found in Microsoft Graph`),
    );

    const run = create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
      snapshotId: 'snap-1',
      targetOwnerId: TARGET_EMAIL,
    });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow(`Restore target owner "${TARGET_EMAIL}"`);
    expect(source_restore.restore_onedrive).not.toHaveBeenCalled();
  });

  it('passes a refusal through unchanged rather than calling it not found', async () => {
    const denied = Object.assign(new Error('Authorization_RequestDenied'), { statusCode: 403 });
    source_identity.resolve_user.mockRejectedValue(denied);

    await expect(
      create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
        snapshotId: 'snap-1',
        targetOwnerId: TARGET_EMAIL,
      }),
    ).rejects.toBe(denied);
  });

  it('looks the email up in the destination tenant on a cross-tenant restore', async () => {
    const target_graph = { resolve_user: vi.fn().mockResolvedValue({ object_id: TARGET_OWNER }) };
    const target_restore = destination_with(target_graph);

    await create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
      snapshotId: 'snap-1',
      targetOwnerId: TARGET_EMAIL,
      targetTenant: create_tenant(DESTINATION),
    });

    expect(target_graph.resolve_user).toHaveBeenCalledWith(TENANT_ID, TARGET_EMAIL, {
      purpose: 'microsoft_365',
    });
    expect(source_identity.resolve_user).not.toHaveBeenCalled();
    expect(forwarded_target(target_restore)).toBe(TARGET_OWNER);
  });

  it("reports Graph's 404 for a cross-tenant target as NotFoundError naming it", async () => {
    const target_restore = destination_with({
      resolve_user: vi.fn().mockRejectedValue(graph_404()),
    });

    const run = create_onedrive_api(TENANT_ID, source).restore(SOURCE_OWNER, {
      snapshotId: 'snap-1',
      targetOwnerId: TARGET_EMAIL,
      targetTenant: create_tenant(DESTINATION),
    });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow(`Restore target owner "${TARGET_EMAIL}"`);
    expect(target_restore.restore_onedrive).not.toHaveBeenCalled();
  });
});
