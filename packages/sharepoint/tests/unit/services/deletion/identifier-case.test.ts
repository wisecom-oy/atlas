/**
 * Issue #38: `deleteOwnerData` given the uppercase spelling of an owner reported
 * success and left the lowercase tree behind -- an erasure that erased nothing.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import 'reflect-metadata';
import { Container } from 'inversify';
import {
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import type { TenantContextFactory } from '@wisecom/atlas-types';
import { SharePointDeletionService } from '@/services/deletion/deletion.service';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

const SITE_LOWER = 'contoso.sharepoint.com,site-guid,web-guid';

/** The slice of storage a deletion sweep touches, with calls recorded. */
interface RecordingStorage {
  delete: Mock;
  delete_version: Mock;
  list: Mock;
  list_versions: Mock;
}

function make_storage(): RecordingStorage {
  return {
    delete: vi.fn().mockResolvedValue(undefined),
    delete_version: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
    list_versions: vi.fn().mockResolvedValue([]),
  };
}

describe('deletion prefixes ignore identifier case', () => {
  let storage: RecordingStorage;
  let container: Container;

  beforeEach(() => {
    storage = make_storage();
    const factory = {
      create: vi.fn(),
      create_readonly: vi.fn().mockResolvedValue({ storage, destroy: vi.fn() }),
      create_storage_only: vi.fn().mockResolvedValue({ storage }),
    } as unknown as TenantContextFactory;

    container = new Container();
    container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(factory);
    container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
    container.bind(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN).toConstantValue({});
    container.bind(SharePointDeletionService).toSelf();
  });

  const swept = (): string[] => storage.list_versions.mock.calls.map(([scope]) => scope as string);

  it('sweeps the lowercase site tree when handed a mixed-case site id', async () => {
    await container
      .get(SharePointDeletionService)
      .delete_site_data('t', 'Contoso.SharePoint.com,SITE-GUID,WEB-GUID');

    expect(swept()[0]).toBe(`sharepoint/manifests/${SITE_LOWER}/`);
  });
});
