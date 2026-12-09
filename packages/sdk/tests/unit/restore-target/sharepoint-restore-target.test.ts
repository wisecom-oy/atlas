import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Container } from 'inversify';
import { NotFoundError } from '@wisecom/atlas-types';
import { create_tenant } from '@/restore-target/target-tenant';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';

const create_container_from_config = vi.hoisted(() => vi.fn());
vi.mock('@/container', () => ({ create_container_from_config }));

const TENANT_ID = 'tenant-source';
const SOURCE_SITE = '11111111-1111-1111-1111-111111111111,22222222-2222-2222-2222-222222222222';
const TARGET_SITE = '33333333-3333-3333-3333-333333333333,44444444-4444-4444-4444-444444444444';
const TARGET_URL = 'https://contoso.sharepoint.com/sites/Target';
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

let source_restore: { restore_sharepoint: ReturnType<typeof vi.fn> };
let source_connector: { resolve_site: ReturnType<typeof vi.fn> };
let source: Container;

beforeEach(() => {
  create_container_from_config.mockReset();
  source_restore = { restore_sharepoint: vi.fn().mockResolvedValue({ snapshot_id: 'snap-1' }) };
  source_connector = { resolve_site: vi.fn().mockResolvedValue({ site_id: TARGET_SITE }) };
  source = fake_container({
    AtlasConfig: { tenant_id: TENANT_ID },
    SharePointRestoreUseCase: source_restore,
    SharePointSiteConnector: source_connector,
    UserIdentityResolver: { resolve_user: vi.fn() },
  });
});

function forwarded_target(restore: { restore_sharepoint: ReturnType<typeof vi.fn> }): unknown {
  return (restore.restore_sharepoint.mock.calls[0]![2] as { target_site_id?: string })
    .target_site_id;
}

function restore_into(target: string, extra: Record<string, unknown> = {}) {
  return create_sharepoint_api(TENANT_ID, source).restore(SOURCE_SITE, {
    snapshotId: 'snap-1',
    targetSiteId: target,
    ...extra,
  });
}

describe('sharepoint.restore() target resolution (issue #1053)', () => {
  it('resolves a targetSiteId given as a URL to its site ID', async () => {
    await restore_into(TARGET_URL);

    expect(source_connector.resolve_site).toHaveBeenCalledWith({
      tenant_id: TENANT_ID,
      site_url_or_id: TARGET_URL,
    });
    expect(forwarded_target(source_restore)).toBe(TARGET_SITE);
  });

  it('looks a composite site ID up too, since the target is a live site', async () => {
    await restore_into(`contoso.sharepoint.com,${TARGET_SITE}`);

    expect(source_connector.resolve_site).toHaveBeenCalledWith({
      tenant_id: TENANT_ID,
      site_url_or_id: `contoso.sharepoint.com,${TARGET_SITE}`,
    });
    expect(forwarded_target(source_restore)).toBe(TARGET_SITE);
  });

  it('reports a site Graph does not know as NotFoundError naming it', async () => {
    source_connector.resolve_site.mockRejectedValue(
      Object.assign(new Error('itemNotFound'), { statusCode: 404 }),
    );

    const run = restore_into(TARGET_URL);

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow(`Restore target site "${TARGET_URL}"`);
    expect(source_restore.restore_sharepoint).not.toHaveBeenCalled();
  });

  it.each([TARGET_URL, TARGET_SITE])(
    'resolves %s through the destination tenant on a cross-tenant restore',
    async (target) => {
      const target_restore = {
        restore_sharepoint: vi.fn().mockResolvedValue({ snapshot_id: 's' }),
      };
      const target_connector = {
        resolve_site: vi.fn().mockResolvedValue({ site_id: TARGET_SITE }),
      };
      create_container_from_config.mockReturnValue(
        fake_container({
          SharePointRestoreUseCase: target_restore,
          SharePointSiteConnector: target_connector,
          GraphIdentityResolver: { resolve_user: vi.fn() },
        }),
      );

      await restore_into(target, { targetTenant: create_tenant(DESTINATION) });

      expect(target_connector.resolve_site).toHaveBeenCalledWith({
        tenant_id: TENANT_ID,
        site_url_or_id: target,
      });
      expect(source_connector.resolve_site).not.toHaveBeenCalled();
      expect(forwarded_target(target_restore)).toBe(TARGET_SITE);
    },
  );
});
