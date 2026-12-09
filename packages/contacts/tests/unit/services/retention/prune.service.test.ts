import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { ObjectLockRetainedError } from '@wisecom/atlas-types';
import { ContactsVerificationService } from '@/services/verification/verification.service';
import { contacts_delta_cursor_key, contacts_manifest_key } from '@/services/shared/storage-keys';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { MAILBOX, day, prune_rig, snapshot_id, three_snapshots } from './prune-fixtures';

/** Issue #988: prune a mailbox's contacts snapshots and the content only they referenced. */

async function listed_ids(rig: ReturnType<typeof prune_rig>): Promise<string[]> {
  const listing = await rig.manifests.list_snapshot_summaries(rig.ctx, MAILBOX);
  return listing.summaries.map((row) => row.snapshot_id).sort();
}

describe('ContactsSnapshotPruneService', () => {
  it('removes snapshots before the cut-off and the content only they referenced', async () => {
    const rig = prune_rig();
    const { ada_1, ada_2, bob, cy } = await three_snapshots(rig);

    const result = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(result).toMatchObject({
      dry_run: false,
      removed_snapshot_ids: [snapshot_id(1)],
      baseline_snapshot_ids: [],
      retained_manifest_keys: [],
      failed_manifest_keys: [],
      interrupted: false,
    });
    expect(result.content_sweep_skipped).toBeUndefined();
    expect(result.deleted_manifests).toBe(1);
    expect(result.deleted_objects).toBe(1);
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(false);
    // Still referenced by a kept snapshot, so kept, as are the kept snapshots' other objects.
    for (const key of [
      ada_2.storage_key,
      ada_2.photo_storage_key,
      bob.storage_key,
      cy.storage_key,
    ]) {
      expect(await rig.ctx.storage.exists(key ?? '')).toBe(true);
    }
    expect(await listed_ids(rig)).toEqual([snapshot_id(2), snapshot_id(3)]);
    expect(await rig.manifests.find_by_snapshot(rig.ctx, MAILBOX, snapshot_id(2))).toBeDefined();
  });

  it('leaves every kept snapshot verifying and the delta cursor untouched', async () => {
    const rig = prune_rig();
    await three_snapshots(rig);
    const cursor_key = contacts_delta_cursor_key(MAILBOX);
    await rig.ctx.storage.put(cursor_key, Buffer.from('cursor bound to the newest snapshot'));
    const cursor_versions = rig.bucket.versions(cursor_key).length;

    await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(99) });

    const verifier = new ContactsVerificationService(tenant_factory_for(rig.ctx), rig.manifests);
    const check = await verifier.verify_contacts_snapshot('tenant-1', MAILBOX, snapshot_id(3));
    expect(check.failed).toEqual([]);
    expect(check.passed).toBe(check.total_checked);
    expect(rig.bucket.versions(cursor_key)).toHaveLength(cursor_versions);
  });

  it('never removes the newest snapshot, whatever the cut-off', async () => {
    const rig = prune_rig();
    const { ada_2, bob, cy } = await three_snapshots(rig);

    const result = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(99) });

    expect(result.removed_snapshot_ids.sort()).toEqual([snapshot_id(1), snapshot_id(2)]);
    expect(await listed_ids(rig)).toEqual([snapshot_id(3)]);
    expect(await rig.ctx.storage.exists(bob.storage_key)).toBe(false);
    expect(await rig.ctx.storage.exists(ada_2.storage_key)).toBe(true);
    expect(await rig.ctx.storage.exists(ada_2.photo_storage_key ?? '')).toBe(true);
    expect(await rig.ctx.storage.exists(cy.storage_key)).toBe(true);
  });

  it('reports what a dry run would remove and changes nothing', async () => {
    const rig = prune_rig();
    const { ada_1 } = await three_snapshots(rig);

    const result = await rig.service.prune_snapshots('tenant-1', MAILBOX, {
      before: day(2),
      dry_run: true,
    });

    expect(result).toMatchObject({ dry_run: true, removed_snapshot_ids: [snapshot_id(1)] });
    expect(result.deleted_manifests).toBe(1);
    expect(result.deleted_objects).toBe(1);
    expect(result.deleted_bytes).toBeGreaterThan(0);
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(true);
    expect(await listed_ids(rig)).toEqual([snapshot_id(1), snapshot_id(2), snapshot_id(3)]);
  });

  it('lists a manifest Object Lock retains, keeps what it references, and removes both later', async () => {
    const rig = prune_rig();
    const { ada_1 } = await three_snapshots(rig);
    const key = contacts_manifest_key(MAILBOX, snapshot_id(1));
    const version = rig.bucket.versions(key)[0]?.version_id ?? '';
    rig.bucket.lock(version, new ObjectLockRetainedError(key));

    const first = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(first.retained_manifest_keys).toEqual([key]);
    expect(first.removed_snapshot_ids).toEqual([]);
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(true);

    rig.bucket.lock(version, undefined as unknown as Error);
    const second = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(second.removed_snapshot_ids).toEqual([snapshot_id(1)]);
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(false);
  });

  it('removes old snapshots but sweeps no content while a manifest is quarantined', async () => {
    const rig = prune_rig();
    const { ada_1 } = await three_snapshots(rig);
    await rig.ctx.storage.put(
      `_quarantine/${contacts_manifest_key(MAILBOX, 'ct-snap-1-old')}`,
      Buffer.from('x'),
    );

    const result = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(result.removed_snapshot_ids).toEqual([snapshot_id(1)]);
    expect(result.content_sweep_skipped).toBe('quarantined_objects');
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(true);
  });

  it('finishes the sweep on a rerun after a run stopped between steps', async () => {
    const rig = prune_rig();
    const { ada_1, ada_2 } = await three_snapshots(rig);
    let checks = 0;

    // Stops at the third check, once the old manifest is gone and before the sweep.
    const stopped = await rig.service.prune_snapshots('tenant-1', MAILBOX, {
      before: day(2),
      should_interrupt: () => ++checks >= 3,
    });

    expect(stopped).toMatchObject({ interrupted: true, removed_snapshot_ids: [snapshot_id(1)] });
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(true);
    expect(await rig.ctx.storage.exists(ada_2.storage_key)).toBe(true);

    const rerun = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(rerun.interrupted).toBe(false);
    expect(await rig.ctx.storage.exists(ada_1.storage_key)).toBe(false);
    expect(await rig.ctx.storage.exists(ada_2.storage_key)).toBe(true);
  });

  it('leaves nothing to do on a second run', async () => {
    const rig = prune_rig();
    await three_snapshots(rig);
    await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    const again = await rig.service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(again.removed_snapshot_ids).toEqual([]);
    expect(again.deleted_objects + again.deleted_manifests).toBe(0);
  });
});
