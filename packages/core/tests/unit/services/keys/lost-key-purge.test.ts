import { describe, expect, it } from 'vitest';
import type { AtlasConfig } from '@/utils/config';
import type { OldWrapperPurgeReport } from '@wisecom/atlas-types';
import { TenantPurgeService } from '@/services/deletion/tenant-purge.service';
import { OldWrapperPurgeService } from '@/services/keys/old-wrapper-purge.service';
import { TenantSetRewrapService } from '@/services/keys/tenant-set-rewrap.service';
import {
  DEK_KEY,
  NEW_PASSPHRASE,
  OLD_PASSPHRASE,
  key_set_rig,
  type KeySetRig,
} from './key-set-rig';

/**
 * Issue #1237. The old-wrapper purge reported a bucket that lost its key as complete once no
 * version of the key was left, and a purged tenant must not look like one that lost its key.
 */

const MANIFEST = 'manifests/m/s.json';

function purge(rig: KeySetRig): Promise<OldWrapperPurgeReport> {
  const config = { encryption_passphrase: NEW_PASSPHRASE } as AtlasConfig;
  return new OldWrapperPurgeService(rig.factory, config, rig.leases).purge_old_wrappers({
    tenant_ids: ['a'],
    previous_passphrases: [OLD_PASSPHRASE],
  });
}

describe('purge_old_wrappers over a bucket that lost its data key (issue #1237)', () => {
  it('is not complete when backups are left and no version of the key is', async () => {
    const rig = await key_set_rig({ a: null });
    await rig.tenants.get('a')!.bucket.storage.put(MANIFEST, Buffer.from('ciphertext'));

    const report = await purge(rig);

    expect(report.complete).toBe(false);
    expect(report.outcomes[0]).toMatchObject({ status: 'failed', versions: [] });
    expect(report.outcomes[0]!.detail).toContain('"Missing data key"');
  });

  it('keeps every version behind a delete marker and names the way back', async () => {
    const rig = await key_set_rig({ a: OLD_PASSPHRASE }, { with_delete_markers: true });
    await rig.rewrap_as('a', NEW_PASSPHRASE);
    const bucket = rig.tenants.get('a')!.bucket;
    await bucket.storage.put(MANIFEST, Buffer.from('ciphertext'));
    await bucket.storage.delete(DEK_KEY);

    const report = await purge(rig);

    expect(report.complete).toBe(false);
    expect(report.outcomes[0]).toMatchObject({ status: 'versions_left' });
    expect(report.outcomes[0]!.versions.map((v) => v.status)).toEqual(['unverified', 'unverified']);
    expect(report.outcomes[0]!.detail).toContain('"Missing data key"');
    expect(bucket.versions(DEK_KEY)).toHaveLength(2);
  });
});

describe('key commands after a tenant purge (issue #1237)', () => {
  it('settles the purged tenant, also after a rotation and a delete marker', async () => {
    const rig = await key_set_rig({ a: OLD_PASSPHRASE }, { with_delete_markers: true });
    await rig.rewrap_as('a', NEW_PASSPHRASE);
    const storage = rig.tenants.get('a')!.bucket.storage;
    await storage.put(MANIFEST, Buffer.from('ciphertext'));
    await storage.delete(DEK_KEY);

    await new TenantPurgeService(rig.factory, rig.leases).purge_tenant('a');
    const rewrap = await new TenantSetRewrapService(rig.factory, rig.leases).rewrap_tenant_set({
      tenant_ids: ['a'],
      current_passphrase: OLD_PASSPHRASE,
      next_passphrase: NEW_PASSPHRASE,
    });

    expect(rewrap).toMatchObject({ complete: true, outcomes: [{ status: 'no_key' }] });
    expect(await purge(rig)).toMatchObject({ complete: true, outcomes: [{ status: 'no_key' }] });
  });
});
