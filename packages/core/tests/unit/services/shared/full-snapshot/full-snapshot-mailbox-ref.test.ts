import { describe, expect, it } from 'vitest';

import {
  full_snapshot_owner_ref,
  full_snapshot_target_ref,
} from '@/services/shared/full-snapshot/full-snapshot-mailbox-ref';

/** Issue #1083: each helper names the right mailbox, and the tenant stays the tenant. */
describe('full-snapshot mailbox refs', () => {
  it('names the owner a backup or status peek reads', () => {
    expect(full_snapshot_owner_ref({ tenant_id: 'tenant-1', mailbox_id: 'owner-1' })).toEqual({
      tenant_id: 'tenant-1',
      mailbox_id: 'owner-1',
    });
  });

  it('names the target a restore writes into', () => {
    expect(
      full_snapshot_target_ref({ tenant_id: 'tenant-1', target_mailbox_id: 'target-1' }),
    ).toEqual({ tenant_id: 'tenant-1', mailbox_id: 'target-1' });
  });

  it('carries only the two fields, so a run passed whole leaks nothing to the connector', () => {
    const run = { tenant_id: 'tenant-1', target_mailbox_id: 'target-1', mailbox_id: 'source-1' };

    expect(Object.keys(full_snapshot_target_ref(run)).sort()).toEqual(['mailbox_id', 'tenant_id']);
    expect(full_snapshot_target_ref(run).mailbox_id).toBe('target-1');
  });
});
