import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { TenantContext } from '@wisecom/atlas-types';
import { in_memory_versioned_storage } from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { read_only_storage } from '@wisecom/atlas-types/testing/object-storage/read-only-storage';
import {
  content_keys_under,
  run_content_sweep,
} from '@wisecom/atlas-types/testing/retention/content-sweep-outcome';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { OutlookSnapshotPruneService } from '@/services/retention/prune.service';
import { OutlookReferencedContentService } from '@/services/retention/referenced-content.service';
import { BLOBS, HISTORY, OWNER, attachment_key, blob_key, manifest_key } from './prune.fixtures';

/** Issue #1150: the messages and legacy attachments a mailbox's snapshots reference, read only. */

/** A mailbox still stored under its address, as Atlas 5 wrote it. */
const LEGACY_OWNER = 'user@example.com';
const LEGACY_BLOB = `data/${LEGACY_OWNER}/x`;

const content_of = (owner: string): string[] => [`data/${owner}/`, `attachments/${owner}/`];

async function rig() {
  const ctx: TenantContext = {
    ...in_memory_tenant_context('t').ctx,
    storage: in_memory_versioned_storage().storage,
  };
  const manifests = new S3OutlookManifestRepository();
  for (const manifest of HISTORY) await manifests.save(ctx, manifest);
  const orphans = [blob_key('orphan'), attachment_key('orphan')];
  const contents = [...BLOBS.map(blob_key), attachment_key('d'), LEGACY_BLOB, ...orphans];
  for (const key of contents) await ctx.storage.put(key, Buffer.from('content'));
  const view = read_only_storage(ctx.storage);
  const find = async (owner = OWNER) =>
    new OutlookReferencedContentService(
      tenant_factory_for({ ...ctx, storage: view.storage }),
      manifests,
    ).find_referenced_content('t', owner, {
      candidates: await content_keys_under(ctx.storage, content_of(owner)),
    });
  const prune = new OutlookSnapshotPruneService(
    tenant_factory_for(ctx),
    manifests,
    stub_owner_leases().leases,
  );
  return { ctx, manifests, view, find, prune, orphans };
}

describe('OutlookReferencedContentService', () => {
  it('answers as the sweep decides, from a store that refuses every write', async () => {
    const { ctx, prune, find, view, orphans } = await rig();

    const answer = await find();
    const sweep = await run_content_sweep(ctx.storage, content_of(OWNER), (options) =>
      prune.prune_snapshots('t', OWNER, options),
    );

    expect(sweep.deleted).toEqual(orphans);
    expect(sweep.kept).toEqual([...BLOBS.map(blob_key), attachment_key('d')]);
    expect(answer).toEqual({
      status: 'complete',
      referenced: sweep.kept,
      unreferenced: sweep.deleted,
    });
    expect(view.refused).toEqual([]);
  });

  it('reads a mailbox stored under its address when given that address', async () => {
    const { ctx, manifests, find } = await rig();
    const [first] = HISTORY;
    const entries = [{ ...first!.entries[0]!, storage_key: LEGACY_BLOB }];
    await manifests.save(ctx, {
      ...first!,
      owner_id: LEGACY_OWNER,
      snapshot_id: 'legacy',
      entries,
      total_objects: 1,
    });

    expect(await find(LEGACY_OWNER)).toEqual({
      status: 'complete',
      referenced: [LEGACY_BLOB],
      unreferenced: [],
    });
  });

  it('does not call content unreferenced when the owner id names no snapshots', async () => {
    const { find } = await rig();

    expect(await find(LEGACY_OWNER)).toEqual({ status: 'unknown', reason: 'no_snapshots' });
  });

  it('has no answer while a manifest is damaged, and names it', async () => {
    const { ctx, find } = await rig();
    await ctx.storage.put(manifest_key('s1'), Buffer.from('damaged'));

    expect(await find()).toEqual({
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadable_keys: [manifest_key('s1')],
    });
  });

  it('has no answer while a manifest is quarantined', async () => {
    const { ctx, find } = await rig();
    await ctx.storage.put(`_quarantine/${manifest_key('s0')}`, Buffer.from('damaged'));

    expect(await find()).toEqual({ status: 'unknown', reason: 'quarantined_objects' });
  });
});
