/**
 * Issue #1155: `delete -m` found the snapshot pointers through the mailbox's manifests, but erased
 * the manifests first. A deletion killed in between left pointers no later deletion could find.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManifestRepository, ObjectStorage, TenantContextFactory } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { crash_after_writes } from '@wisecom/atlas-types/testing/object-storage/crash-after-writes';
import {
  in_memory_versioned_storage,
  type InMemoryVersionedStorage,
} from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { DeletionService } from '@/services/deletion/deletion.service';

const OWNER = '00000000-0000-0000-0000-00000000abcd';
const OTHER = '00000000-0000-0000-0000-00000000ffff';

const manifest_key = (owner: string, id: string): string => `manifests/${owner}/${id}.json`;
const pointer_key = (id: string): string => `_meta/outlook-manifests/snapshots/${id}.json`;
const id_set_key = (owner: string, id: string): string =>
  `_meta/outlook-manifests/owners/${owner}/id-sets/${id}.json`;
const replication_key = (id: string): string => `_meta/replication/${OWNER}/${id}/replica-a.json`;

/** Everything one mailbox with these snapshots keeps in the bucket. */
function mailbox_keys(owner: string, snapshot_ids: string[]): string[] {
  return [
    ...snapshot_ids.flatMap((id) => [
      manifest_key(owner, id),
      pointer_key(id),
      id_set_key(owner, id),
    ]),
    `_meta/outlook-manifests/owners/${owner}/latest.json`,
    `_meta/outlook-manifests/owners/${owner}/summary.json`,
    `_meta/outlook-cursors/${owner}.json`,
    `data/${owner}/aaa`,
    `attachments/${owner}/bbb`,
  ];
}

/** What a deletion of `OWNER` must leave alone, a OneDrive snapshot of the same user included. */
const NOT_OURS = [
  ...mailbox_keys(OTHER, ['other-1', 'other-2']),
  `onedrive/manifests/${OWNER}/drive-1.json`,
  replication_key('drive-1'),
].sort();

const OURS = [
  ...mailbox_keys(OWNER, ['snap-1', 'snap-2']),
  replication_key('snap-1'),
  replication_key('snap-2'),
  `_quarantine/manifests/${OWNER}/snap-q.json`,
  `_quarantine/manifests/${OWNER}/snap-q.json.1760000000000`,
  pointer_key('snap-q'),
];

async function bucket_of(keys: string[]): Promise<InMemoryVersionedStorage> {
  const bucket = in_memory_versioned_storage();
  for (const key of keys) await bucket.storage.put(key, Buffer.from(key));
  return bucket;
}

async function delete_mailbox(storage: ObjectStorage): Promise<void> {
  const factory = {
    create_storage_only: async () => ({ tenant_id: 't', storage }),
  } as unknown as TenantContextFactory;
  const leases = stub_owner_leases().leases;
  await new DeletionService(factory, {} as ManifestRepository, leases).delete_mailbox_data(
    't',
    OWNER,
  );
}

describe('a mailbox deletion that was interrupted and then repeated', () => {
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
    vi.spyOn(logger, 'warn').mockImplementation((message: string) => void warnings.push(message));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leaves nothing of the mailbox, whichever delete it was killed before', async () => {
    const counted = crash_after_writes((await bucket_of([...OURS, ...NOT_OURS])).storage, Infinity);
    await delete_mailbox(counted.storage);
    expect(counted.writes()).toBeGreaterThanOrEqual(OURS.length);

    for (let crash_at = 0; crash_at < counted.writes(); crash_at++) {
      const { storage } = await bucket_of([...OURS, ...NOT_OURS]);
      // The killed run may count its failed deletes or reject; only what it left behind matters.
      await delete_mailbox(crash_after_writes(storage, crash_at).storage).catch(() => undefined);
      expect((await storage.list('')).length).toBeGreaterThan(NOT_OURS.length);

      await delete_mailbox(storage);

      expect(await storage.list(''), `killed before delete ${crash_at}`).toEqual(NOT_OURS);
    }
    expect(warnings).toEqual([]);
  });

  it('erases the pointers of manifests that an earlier release already deleted', async () => {
    const manifests = [manifest_key(OWNER, 'snap-1'), manifest_key(OWNER, 'snap-2')];
    const { storage } = await bucket_of([
      ...OURS.filter((key) => !manifests.includes(key)),
      ...NOT_OURS,
    ]);

    await delete_mailbox(storage);

    expect(await storage.list('')).toEqual(NOT_OURS);
    expect(warnings).toEqual([]);
  });

  it('reports the pointers it cannot attribute and leaves them in place', async () => {
    const orphans = [pointer_key('snap-1'), pointer_key('snap-2')];
    const { storage } = await bucket_of([...orphans, ...NOT_OURS]);

    await delete_mailbox(storage);

    expect(await storage.list('')).toEqual([...orphans, ...NOT_OURS].sort());
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('2 Outlook snapshot pointer(s)');
    for (const key of orphans) expect(warnings[0]).toContain(key);
    expect(warnings[0]).not.toContain('other-1');
  });

  it('counts a pointer as accounted for while its manifest is only quarantined', async () => {
    const quarantined = [`_quarantine/manifests/${OTHER}/other-q.json`, pointer_key('other-q')];
    const { storage } = await bucket_of([...quarantined, ...NOT_OURS]);

    await delete_mailbox(storage);

    expect(await storage.list('')).toEqual([...quarantined, ...NOT_OURS].sort());
    expect(warnings).toEqual([]);
  });

  it('completes when the check for leftover pointers cannot list the bucket', async () => {
    const { storage } = await bucket_of([...OURS, ...NOT_OURS]);
    const list = storage.list.bind(storage);
    storage.list = async (prefix: string, limit?: number): Promise<string[]> => {
      if (prefix === '_meta/outlook-manifests/snapshots/') throw new Error('SlowDown');
      return list(prefix, limit);
    };

    await delete_mailbox(storage);

    expect(await list('')).toEqual(NOT_OURS);
    expect(warnings).toEqual([expect.stringContaining('SlowDown')]);
  });
});
