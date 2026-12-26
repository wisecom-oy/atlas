/**
 * SharePoint erasure. It was deleting visible keys only, so in a versioned bucket it
 * reported success while every byte stayed retrievable.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { SharePointDeletionService } from '@/services/deletion/deletion.service';
import {
  NotFoundError,
  OwnerBusyError,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  type TenantContextFactory,
} from '@wisecom/atlas-types';
import type { DeletionStorage } from '@wisecom/atlas-core/services/deletion/shared/prefix-deleter';
import {
  stub_owner_leases,
  type StubOwnerLeases,
} from '@wisecom/atlas-types/testing/stub-owner-leases';

const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

type PurgeStorage = DeletionStorage & {
  put: ReturnType<typeof vi.fn>;
  abort_incomplete_uploads: ReturnType<typeof vi.fn>;
};

function make_storage(): PurgeStorage {
  return {
    delete: vi.fn().mockResolvedValue(undefined),
    delete_version: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
    list_versions: vi.fn().mockResolvedValue([]),
    put: vi.fn().mockResolvedValue(undefined),
    abort_incomplete_uploads: vi.fn().mockResolvedValue(0),
  };
}

describe('workload deletion', () => {
  let storage: PurgeStorage;
  let factory: TenantContextFactory;
  let sharepoint: SharePointDeletionService;
  let leases: StubOwnerLeases;

  beforeEach(() => {
    storage = make_storage();
    leases = stub_owner_leases();
    factory = {
      create: vi.fn(),
      // delete -s reads the owner's manifests to check the snapshot is the newest (issue #725).
      create_readonly: vi.fn().mockResolvedValue({ tenant_id: 't', storage, destroy: vi.fn() }),
      create_storage_only: vi.fn().mockResolvedValue({ tenant_id: 't', storage }),
    };
    const snap = { snapshot_id: 'snap', created_at: new Date('2026-03-01T10:00:00Z') };
    const find_by_snapshot = vi.fn(async (_ctx: unknown, _owner: string, id: string) =>
      id === 'snap' ? snap : undefined,
    );

    const container = new Container();
    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(factory);
    container.bind(OWNER_LEASE_TOKEN).toConstantValue(leases.leases);
    const forget_snapshot_summary = vi.fn(async () => undefined);
    container.bind(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN).toConstantValue({
      find_by_snapshot,
      list_snapshots_by_site: vi.fn(async () => [snap]),
      forget_snapshot_summary,
    });
    container.bind(SharePointDeletionService).toSelf();

    sharepoint = container.get(SharePointDeletionService);
  });

  it('aborts every staging upload of the site it erases', async () => {
    await sharepoint.delete_site_data('t', SITE);

    expect(storage.abort_incomplete_uploads.mock.calls[0]?.[0]).toContain('sharepoint/staging/');
  });

  describe('SharePointDeletionService', () => {
    it('erases versions rather than hiding them behind a delete marker', async () => {
      const key = `sharepoint/data/${SITE}/blob`;
      vi.mocked(storage.list_versions).mockImplementation(async (prefix) =>
        key.startsWith(prefix) ? [{ key, version_id: 'v1', is_delete_marker: false }] : [],
      );

      const result = await sharepoint.delete_site_data('t', SITE);

      expect(storage.delete_version).toHaveBeenCalledWith(`sharepoint/data/${SITE}/blob`, 'v1');
      expect(storage.delete).not.toHaveBeenCalled();
      expect(result.deleted_objects).toBe(1);
    });

    it('raises NotFoundError when the snapshot manifest does not exist', async () => {
      await expect(sharepoint.delete_snapshot('t', SITE, 'missing')).rejects.toThrow(NotFoundError);
    });

    it('sweeps staging, where an interrupted large-file upload parks content', async () => {
      await sharepoint.delete_site_data('t', SITE);

      const scopes = vi.mocked(storage.list_versions).mock.calls.map(([scope]) => scope);
      expect(scopes).toContain(`sharepoint/staging/${SITE}/`);
    });

    it('erases under the site lease, which needs no tenant key', async () => {
      await sharepoint.delete_site_data('t', SITE);

      expect(leases.requests).toEqual([
        { workload: 'sharepoint', owner_id: SITE, operation: 'delete' },
      ]);
      expect(leases.held()).toBe(0);
      expect(factory.create_readonly).not.toHaveBeenCalled();
    });

    it('erases without the DEK, so a purged tenant can still be cleaned up', async () => {
      await sharepoint.delete_site_data('t', SITE);

      expect(factory.create_storage_only).toHaveBeenCalledWith('t');
      expect(factory.create).not.toHaveBeenCalled();
    });

    it('refuses to erase while another operation holds the site, and deletes nothing', async () => {
      leases.refuse_with(new OwnerBusyError({ workload: 'sharepoint', owner_id: SITE }));

      await expect(sharepoint.delete_site_data('t', SITE)).rejects.toBeInstanceOf(OwnerBusyError);
      await expect(sharepoint.delete_snapshot('t', SITE, 'snap')).rejects.toBeInstanceOf(
        OwnerBusyError,
      );

      expect(storage.list_versions).not.toHaveBeenCalled();
      expect(storage.delete_version).not.toHaveBeenCalled();
    });
  });
});
