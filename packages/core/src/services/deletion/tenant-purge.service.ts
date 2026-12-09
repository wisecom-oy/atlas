import { inject, injectable } from 'inversify';
import type {
  DeletionResult,
  OwnerLeasePort,
  TenantContextFactory,
  TenantPurgeUseCase,
} from '@wisecom/atlas-types';
import { OWNER_LEASE_TOKEN, TENANT_CONTEXT_FACTORY_TOKEN } from '@wisecom/atlas-types';
import { sweep_tenant_bucket } from '@/services/deletion/shared/tenant-purge-sweep';
import { run_with_owner_lease } from '@/services/lease/run-with-owner-lease';

@injectable()
export class TenantPurgeService implements TenantPurgeUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Removes every object in the tenant bucket, including the encrypted DEK.
   * This is irreversible.
   *
   * The sweep covers the whole bucket rather than a list of known prefixes.
   * Each workload owns its own tree -- Outlook at the root, OneDrive and
   * SharePoint under theirs, plus loose keys like the identity registry -- and
   * an enumerated list silently stops erasing whatever ships next (issue #27).
   *
   * The DEK goes last and only if nothing survived: dropping the key while its
   * ciphertext is still retained would leave data that can neither be restored
   * nor claimed erased.
   *
   * Takes the tenant lease before the first write, so it is refused with
   * `OwnerBusyError` while any owner of the tenant has a live lease, and while
   * a re-wrap runs (issue #739). The lease is released at the end, on failure too.
   */
  async purge_tenant(tenant_id: string): Promise<DeletionResult> {
    const ctx = await this._tenant_factory.create_storage_only(tenant_id);
    return run_with_owner_lease(
      this._leases,
      ctx,
      { workload: 'tenant', owner_id: tenant_id, operation: 'purge' },
      (lease) => sweep_tenant_bucket(ctx.storage, lease),
    );
  }
}
