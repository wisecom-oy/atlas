import { describe, expect, it } from 'vitest';
import type { AtlasConfig } from '@/utils/config';
import type { ObjectStorage, TenantSetRewrapReport } from '@wisecom/atlas-types';
import { DataKeyMissingError } from '@wisecom/atlas-types';
import { DekWrapperMissingError } from '@/services/keys/dek-rewrap.errors';
import { DekRewrapService } from '@/services/keys/dek-rewrap.service';
import { TenantSetRewrapService } from '@/services/keys/tenant-set-rewrap.service';
import {
  DEK_KEY,
  NEW_PASSPHRASE,
  OLD_PASSPHRASE,
  key_set_rig,
  type KeySetRig,
} from './key-set-rig';

/**
 * Issue #1237. A bucket that lost `_meta/dek.enc` was settled as `no_key`, so the run counted as
 * complete and the old passphrase was retired, although a recovered key still needs it.
 */

const MANIFEST = 'manifests/m/s.json';

/** Two tenants: `a` is healthy, and `b` is seeded with its key and one backup. */
async function rig_with_backup(): Promise<{ rig: KeySetRig; storage: ObjectStorage }> {
  const rig = await key_set_rig(
    { a: OLD_PASSPHRASE, b: OLD_PASSPHRASE },
    { with_delete_markers: true },
  );
  const storage = rig.tenants.get('b')!.bucket.storage;
  await storage.put(MANIFEST, Buffer.from('ciphertext'));
  return { rig, storage };
}

function rotate(rig: KeySetRig, tenant_ids = ['b', 'a']): Promise<TenantSetRewrapReport> {
  return new TenantSetRewrapService(rig.factory, rig.leases).rewrap_tenant_set({
    tenant_ids,
    current_passphrase: OLD_PASSPHRASE,
    next_passphrase: NEW_PASSPHRASE,
  });
}

/** Deletes every version of the key, as an expired version or a bucket without versioning does. */
async function erase_key(storage: ObjectStorage): Promise<void> {
  for (const v of await storage.list_versions(DEK_KEY)) {
    await storage.delete_version(v.key, v.version_id);
  }
}

/** Removes the delete marker over the key, the first recovery route in the troubleshooting page. */
async function remove_delete_marker(storage: ObjectStorage): Promise<void> {
  const marker = (await storage.list_versions(DEK_KEY)).find((v) => v.is_delete_marker);
  await storage.delete_version(DEK_KEY, marker!.version_id);
}

function storage_error(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

describe('rewrap_tenant_set over a bucket that lost its data key (issue #1237)', () => {
  it('is not complete, names the missing key and still re-wraps the other tenant', async () => {
    const { rig, storage } = await rig_with_backup();
    await erase_key(storage);

    const report = await rotate(rig);

    expect(report.complete).toBe(false);
    expect(report.outcomes.map((o) => o.status)).toEqual(['failed', 'rewrapped']);
    const detail = (report.outcomes[0] as { detail: string }).detail;
    expect(detail).toContain(DEK_KEY);
    expect(detail).toContain(MANIFEST);
    expect(detail).toMatch(/keep the old passphrase/i);
    expect(detail).toContain('docs/troubleshooting.md, "Missing data key"');
  });

  it('is not complete when only an older version of the key is left', async () => {
    const rig = await key_set_rig({ b: OLD_PASSPHRASE }, { with_delete_markers: true });
    await rig.tenants.get('b')!.bucket.storage.delete(DEK_KEY);

    const report = await rotate(rig, ['b']);

    expect(report.complete).toBe(false);
    expect(report.outcomes[0]).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining('older version'),
    });
  });

  it('re-wraps the recovered key when the same call runs again', async () => {
    const { rig, storage } = await rig_with_backup();
    await storage.delete(DEK_KEY);
    expect((await rotate(rig)).complete).toBe(false);

    await remove_delete_marker(storage);
    const second = await rotate(rig);

    expect(second.outcomes.map((o) => o.status)).toEqual(['rewrapped', 'already_rewrapped']);
    expect(second.complete).toBe(true);
    expect(await rig.opens_with('b', NEW_PASSPHRASE)).toEqual(rig.tenants.get('b')!.dek);
  });

  it('settles an empty bucket, one with only leases, and a missing one as no_key', async () => {
    const rig = await key_set_rig({ empty: null, leased: null }, { with_delete_markers: true });
    const leased = rig.tenants.get('leased')!.bucket.storage;
    await leased.put('_meta/tenant-lease.json', Buffer.from('{"expires_at":"2020-01-01"}'));
    await leased.put('_meta/outlook-erasures/m.json', Buffer.from('{}'));

    // Twice, so the second run also sees what the lease of the first one left.
    await rotate(rig, ['empty', 'leased', 'missing']);
    const report = await rotate(rig, ['empty', 'leased', 'missing']);

    expect(report.outcomes.map((o) => o.status)).toEqual(['no_key', 'no_key', 'no_key']);
    expect(report.complete).toBe(true);
  });

  it('re-wraps a key another run stored while this one was looking for lost data', async () => {
    const rig = await key_set_rig({ b: OLD_PASSPHRASE });
    const storage = rig.tenants.get('b')!.bucket.storage;
    const exists = storage.exists.bind(storage);
    let first_look = true;
    storage.exists = async (key: string): Promise<boolean> => {
      if (key !== DEK_KEY || !first_look) return exists(key);
      first_look = false;
      return false;
    };

    expect((await rotate(rig, ['b'])).outcomes[0]).toMatchObject({ status: 'rewrapped' });
  });
});

describe('rewrap_tenant_set when the bucket cannot answer (issue #1237)', () => {
  it.each([
    ['an outage', storage_error('SlowDown', 503), 'SlowDown'],
    ['a refusal', storage_error('AccessDenied', 403), 's3:ListBucketVersions'],
  ])('reports %s of the version listing as failed, not no_key', async (_name, refusal, named) => {
    const rig = await key_set_rig({ b: null });
    rig.tenants.get('b')!.bucket.storage.list_versions = () => Promise.reject(refusal);

    const report = await rotate(rig, ['b']);

    expect(report.outcomes[0]).toMatchObject({ status: 'failed' });
    expect((report.outcomes[0] as { detail: string }).detail).toContain(named);
    expect(report.complete).toBe(false);
  });

  it('reports a failed data listing as failed, never as no_key', async () => {
    const rig = await key_set_rig({ b: null });
    const storage = rig.tenants.get('b')!.bucket.storage;
    const list = storage.list.bind(storage);
    storage.list = (prefix: string, limit?: number): Promise<string[]> =>
      prefix === 'teams/manifests/'
        ? Promise.reject(storage_error('SlowDown', 503))
        : list(prefix, limit);

    expect((await rotate(rig, ['b'])).outcomes[0]).toMatchObject({ status: 'failed' });
  });

  it.each([
    ['NotImplemented', 501],
    ['MethodNotAllowed', 405],
  ])('settles an empty bucket on storage that answers a version listing with %s', async (...e) => {
    const rig = await key_set_rig({ b: null });
    rig.tenants.get('b')!.bucket.storage.list_versions = () => Promise.reject(storage_error(...e));

    const report = await rotate(rig, ['b']);

    expect(report.outcomes).toEqual([{ tenant_id: 'b', status: 'no_key' }]);
    expect(report.complete).toBe(true);
  });
});

describe('rewrap_tenant_dek over a bucket that lost its data key (issue #1237)', () => {
  const rewrap_b = (rig: KeySetRig): Promise<unknown> => {
    const config = { encryption_passphrase: OLD_PASSPHRASE } as AtlasConfig;
    const service = new DekRewrapService(rig.factory, config, rig.leases);
    return service.rewrap_tenant_dek('b', NEW_PASSPHRASE);
  };

  it('rejects as every other command does when the bucket holds backups', async () => {
    const { rig, storage } = await rig_with_backup();
    await storage.delete(DEK_KEY);

    await expect(rewrap_b(rig)).rejects.toMatchObject({
      name: DataKeyMissingError.name,
      key: DEK_KEY,
      found_key: MANIFEST,
    });
  });

  it('names the older version when that is all the bucket holds', async () => {
    const rig = await key_set_rig({ b: OLD_PASSPHRASE }, { with_delete_markers: true });
    await rig.tenants.get('b')!.bucket.storage.delete(DEK_KEY);

    const error = await rewrap_b(rig).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(DekWrapperMissingError);
    expect((error as Error).message).toContain('older version');
  });
});
