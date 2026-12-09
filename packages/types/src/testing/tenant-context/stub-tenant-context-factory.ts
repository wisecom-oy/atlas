import type {
  TenantContext,
  TenantContextFactory,
  TenantStorageContext,
} from '@/ports/tenant/context.port';

/** Tenant factory that hands out the given context; storage-only access is served by `storage_only` when supplied. */
export function tenant_factory_for(
  ctx: TenantContext,
  storage_only?: TenantStorageContext,
): TenantContextFactory {
  return {
    create: async () => ctx,
    create_readonly: async () => ctx,
    create_storage_only: async (): Promise<TenantStorageContext> => {
      if (storage_only === undefined) {
        throw new Error('create_storage_only not expected in this test');
      }
      return storage_only;
    },
  };
}
