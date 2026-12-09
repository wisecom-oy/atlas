import type { DeletionResult } from '@/ports/deletion/use-case.port';

/** Erases every object in a tenant's bucket, across every workload, and its encryption key. */
export interface TenantPurgeUseCase {
  purge_tenant(tenant_id: string): Promise<DeletionResult>;
}
