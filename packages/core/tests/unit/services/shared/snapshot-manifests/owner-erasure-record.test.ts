import { describe, expect, it, vi } from 'vitest';
import { ObjectLockRetainedError, type ObjectStorage } from '@wisecom/atlas-types';
import { in_memory_versioned_storage } from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { stub_held_owner_lease } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { erase_leased_owner_scopes } from '@/services/deletion/shared/leased-owner-deletion';
import {
  load_owner_erasure,
  open_owner_erasure,
  owner_erasure_key,
  record_owner_erasure,
  state_since_erasure,
  NO_ERASURE,
} from '@/services/shared/snapshot-manifests/owner-erasure-record';

/** Issue #1154: what an owner erasure leaves behind must not be mistaken for a backup to resume. */
const OWNER = { workload: 'contacts', owner_id: 'u1' } as const;
const KEY = 'contacts/_meta/u1/erasure.json';
const MANIFESTS = 'contacts/manifests/u1/';

async function bucket_with(...snapshot_ids: string[]) {
  const bucket = in_memory_versioned_storage();
  const storage = bucket.storage as ObjectStorage;
  for (const id of snapshot_ids) await storage.put(`${MANIFESTS}${id}.json`, Buffer.from('{}'));
  return { bucket, storage };
}

const manifest = (snapshot_id: string) => ({ manifest: { snapshot_id }, unreadable_keys: [] });

describe('owner_erasure_key', () => {
  it('sits beside the delta cursor of each workload', () => {
    expect(owner_erasure_key(OWNER)).toBe(KEY);
    expect(owner_erasure_key({ workload: 'outlook', owner_id: 'u1' })).toBe(
      '_meta/outlook-erasures/u1.json',
    );
  });
});

describe('record_owner_erasure', () => {
  it('names the snapshots that exist, and a later one is not covered', async () => {
    const { storage } = await bucket_with('s1', 's2');

    await record_owner_erasure(storage, OWNER);

    const erasure = await load_owner_erasure(storage, OWNER);
    expect(['s1', 's2', 's3'].map(erasure.covers)).toEqual([true, true, false]);
  });

  it('writes nothing for an owner without a manifest', async () => {
    const { storage } = await bucket_with();

    await record_owner_erasure(storage, OWNER);

    expect(await storage.exists(KEY)).toBe(false);
  });

  it('covers a cursor that names no snapshot, but not one bound to none', async () => {
    const { storage } = await bucket_with('s1');
    await record_owner_erasure(storage, OWNER);

    const erasure = await load_owner_erasure(storage, OWNER);

    expect(erasure.covers(undefined)).toBe(true);
    expect(erasure.covers(null)).toBe(false);
  });
});

describe('open_owner_erasure', () => {
  it('keeps the record while a manifest it names exists', async () => {
    const { storage } = await bucket_with('s1', 's2');
    await record_owner_erasure(storage, OWNER);
    await storage.delete(`${MANIFESTS}s1.json`);

    const erasure = await open_owner_erasure(storage, OWNER, stub_held_owner_lease());

    expect(erasure.covers('s2')).toBe(true);
    expect(await storage.exists(KEY)).toBe(true);
  });

  it('removes the record once every manifest it names is gone, and still honours it', async () => {
    const { storage } = await bucket_with('s1');
    await record_owner_erasure(storage, OWNER);
    await storage.delete(`${MANIFESTS}s1.json`);
    await storage.put(`${MANIFESTS}s2.json`, Buffer.from('{}'));

    const erasure = await open_owner_erasure(storage, OWNER, stub_held_owner_lease());

    expect(erasure.covers('s1')).toBe(true);
    expect(await storage.exists(KEY)).toBe(false);
    expect(await open_owner_erasure(storage, OWNER, stub_held_owner_lease())).toBe(NO_ERASURE);
  });

  it('goes on when the settled record cannot be removed', async () => {
    const { storage } = await bucket_with('s1');
    await record_owner_erasure(storage, OWNER);
    await storage.delete(`${MANIFESTS}s1.json`);
    const refusing = { ...storage, delete: vi.fn().mockRejectedValue(new Error('denied')) };

    const erasure = await open_owner_erasure(refusing, OWNER, stub_held_owner_lease());

    expect(erasure.covers('s1')).toBe(true);
  });

  it.each(['not json', '{"format_version":2,"snapshot_ids":[]}', '{"format_version":1}'])(
    'covers every snapshot when the record reads %s',
    async (body) => {
      const { storage } = await bucket_with('s1');
      await storage.put(KEY, Buffer.from(body));

      const erasure = await open_owner_erasure(storage, OWNER, stub_held_owner_lease());

      expect(erasure.covers('anything')).toBe(true);
      expect(await storage.exists(KEY)).toBe(true);
    },
  );
});

describe('state_since_erasure', () => {
  const covering = { covers: (id: string | null | undefined) => id === 'old' };

  it('starts over from a covered manifest and drops any cursor', () => {
    const since = state_since_erasure(covering, manifest('old'), { snapshot_id: 'new' });

    expect(since).toMatchObject({ starts_over: true, cursor: undefined });
    expect(since.latest.manifest).toBeUndefined();
  });

  it('drops only a covered cursor when a newer manifest exists', () => {
    const since = state_since_erasure(covering, manifest('new'), { snapshot_id: 'old' });

    expect(since).toMatchObject({ starts_over: false, cursor: undefined });
    expect(since.latest.manifest).toEqual({ snapshot_id: 'new' });
  });
});

describe('erase_leased_owner_scopes', () => {
  const lease = { ...stub_held_owner_lease(), storage_key: 'contacts/_meta/u1/lease.json' };
  const scopes = ['contacts/_meta/u1/', MANIFESTS];

  it('leaves no version of the record when it removed every manifest', async () => {
    const { storage } = await bucket_with('s1', 's2');

    const result = await erase_leased_owner_scopes(storage, lease, OWNER, scopes);

    expect(result).toMatchObject({ deleted_manifests: 2, deleted_objects: 0 });
    expect(await storage.list_versions('')).toEqual([]);
  });

  it('keeps the record beside a manifest that Object Lock kept', async () => {
    const { bucket, storage } = await bucket_with('s1', 's2');
    const [kept] = await storage.list_versions(`${MANIFESTS}s2.json`);
    bucket.lock(kept?.version_id ?? '', new ObjectLockRetainedError('locked'));

    const result = await erase_leased_owner_scopes(storage, lease, OWNER, scopes);

    expect(result).toMatchObject({ deleted_manifests: 1, retained_manifests: 1 });
    expect((await load_owner_erasure(storage, OWNER)).covers('s2')).toBe(true);
  });
});
