import { vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { TenantPurgeService } from '@/services/deletion/tenant-purge.service';
import {
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  type ObjectStorage,
  type TenantContextFactory,
  type TenantStorageContext,
} from '@wisecom/atlas-types';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

function make_mock_storage(): ObjectStorage {
  return {
    put: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
    delete_version: vi.fn(),
    exists: vi.fn().mockResolvedValue(false),
    list_stale: vi.fn(async () => []),
    list: vi.fn().mockResolvedValue([]),
    list_versions: vi.fn().mockResolvedValue([]),
    begin_multipart_upload: vi.fn().mockResolvedValue({
      upload_part: vi.fn(),
      complete: vi.fn(),
      abort: vi.fn(),
    }),
    copy: vi.fn(),
    get_with_etag: vi.fn(),
    get_stream: vi.fn(),
    validate_object_lock_policy: vi.fn(),
    abort_incomplete_uploads: vi.fn().mockResolvedValue(0),
    probe_immutability: vi.fn().mockResolvedValue({
      bucket: 'test-bucket',
      reachable: true,
      versioning_enabled: true,
      object_lock_enabled: true,
      mode_supported: true,
    }),
  };
}

/** A `TenantPurgeService` over a mocked bucket and the stub owner leases. */
export interface TenantPurgeRig {
  readonly service: TenantPurgeService;
  readonly mock_context: TenantStorageContext;
  readonly mock_factory: TenantContextFactory;
}

/** Builds the service from the container, as the CLI and SDK resolve it. */
export function tenant_purge_rig(): TenantPurgeRig {
  const mock_context: TenantStorageContext = {
    tenant_id: 'test-tenant',
    storage: make_mock_storage(),
  };
  const mock_factory: TenantContextFactory = {
    create: vi.fn(),
    create_readonly: vi.fn(),
    create_storage_only: vi.fn().mockResolvedValue(mock_context),
  };

  const container = new Container();
  container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(mock_factory);
  container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
  container.bind(TenantPurgeService).toSelf();

  return { service: container.get(TenantPurgeService), mock_context, mock_factory };
}
