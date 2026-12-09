import type { OwnerLeasePort, TenantContextFactory } from '@wisecom/atlas-types';

/** The ports every Contacts or Calendar backup and restore runs on: tenant contexts and the lease. */
export interface FullSnapshotPorts {
  readonly tenant_factory: TenantContextFactory;
  readonly leases: OwnerLeasePort;
}
