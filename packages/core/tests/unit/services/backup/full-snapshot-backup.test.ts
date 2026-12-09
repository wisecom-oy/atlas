import { describe, expect, it, vi } from 'vitest';
import type { OperationProgressEvent } from '@wisecom/atlas-types';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { backup_full_snapshot } from '@/services/backup/full-snapshot-backup';
import type { FullSnapshotBackupOptions } from '@/services/backup/full-snapshot-backup-target';
import {
  box,
  item,
  item_target,
  scripted_steps,
  synced,
  type Box,
  type ItemManifest,
} from './full-snapshot-backup-rig';

function harness(boxes: readonly Box[], steps = scripted_steps({})) {
  const leases = stub_owner_leases();
  // Saves join the lease's own event list, so each write is ordered against its lease check.
  const { target, store } = item_target(boxes, steps, leases.events);
  const tenant = in_memory_tenant_context();
  const tenant_factory = tenant_factory_for(tenant.ctx);
  const create = vi.spyOn(tenant_factory, 'create');
  const backup = (options: FullSnapshotBackupOptions = {}) =>
    backup_full_snapshot(
      { tenant_factory, leases: leases.leases },
      target,
      'tenant-1',
      'Owner@Example.test',
      options,
    );
  return { store, steps, leases, tenant, create, backup };
}

const PREVIOUS: ItemManifest = {
  snapshot_id: 'box-snap-1',
  boxes: [{ box_id: 'a', display_name: 'Box a' }],
  entries: [item('i1', 'a')],
};

describe('backup_full_snapshot', () => {
  it('writes the snapshot, then the cursor, each after a lease check, and skips read-only containers', async () => {
    const steps = scripted_steps({ a: synced([item('i1', 'a')]) });
    const { store, leases, tenant, backup } = harness([box('a'), box('ro', false)], steps);
    const events: OperationProgressEvent[] = [];

    const result = await backup({ on_progress: (event) => events.push(event) });

    expect(leases.requests).toEqual([
      { workload: 'calendar', owner_id: 'owner@example.test', operation: 'backup' },
    ]);
    expect(leases.events).toEqual([
      'acquire',
      'assert',
      'save_manifest',
      'assert',
      'save_cursor',
      'release',
    ]);
    expect(tenant.destroyed()).toBe(1);
    expect(store.saved_manifests).toEqual([result.snapshot]);
    expect(result.snapshot?.boxes).toEqual([{ box_id: 'a', display_name: 'Box a' }]);
    expect(store.saved_cursors).toEqual([
      {
        mailbox_id: 'owner@example.test',
        links: { a: 'link-new' },
        snapshot_id: result.snapshot?.snapshot_id,
      },
    ]);
    expect(steps.sync).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ mailbox_id: 'owner@example.test', interrupted: false });
    expect(result.summary).toMatchObject({
      scanned: 1,
      skipped: [box('ro', false)],
      changed: 1,
      snapshot_created: true,
      no_snapshot_reason: undefined,
      healthy: true,
    });
    expect(events.map((event) => event.phase)).toEqual([
      'discovering',
      'processing',
      'finalizing',
      'completed',
    ]);
  });

  it('writes no snapshot when nothing changed and binds the cursor to the previous one', async () => {
    const steps = scripted_steps({ a: synced([item('i1', 'a')]) });
    const { store, backup } = harness([box('a')], steps);
    store.latest = { manifest: PREVIOUS, unreadable_keys: [] };
    store.cursor = {
      mailbox_id: 'owner@example.test',
      links: { a: 'link-old' },
      snapshot_id: 'box-snap-1',
    };

    const result = await backup();

    expect(steps.sync).toHaveBeenCalledWith(box('a'), PREVIOUS.entries, 'link-old');
    expect(store.saved_manifests).toEqual([]);
    expect(store.saved_cursors).toEqual([
      { mailbox_id: 'owner@example.test', links: { a: 'link-new' }, snapshot_id: 'box-snap-1' },
    ]);
    expect(result.summary).toMatchObject({
      snapshot_created: false,
      no_snapshot_reason: 'no_changes',
    });
  });

  it('resumes no link from a cursor bound to a snapshot since deleted (issue #704)', async () => {
    const steps = scripted_steps({ a: synced([item('i1', 'a')]) });
    const { store, backup } = harness([box('a')], steps);
    store.latest = { manifest: PREVIOUS, unreadable_keys: [] };
    store.cursor = {
      mailbox_id: 'owner@example.test',
      links: { a: 'link-old' },
      snapshot_id: 'box-snap-deleted',
    };

    await backup();

    expect(steps.sync).toHaveBeenCalledWith(box('a'), PREVIOUS.entries, undefined);
    expect(store.saved_cursors).toEqual([
      { mailbox_id: 'owner@example.test', links: { a: 'link-new' }, snapshot_id: 'box-snap-1' },
    ]);
  });

  it('does not read the cursor on a full run', async () => {
    const { store, steps, backup } = harness([box('a')]);
    store.latest = { manifest: PREVIOUS, unreadable_keys: [] };

    await backup({ force_full: true });

    expect(store.load_cursor).not.toHaveBeenCalled();
    expect(steps.sync).toHaveBeenCalledWith(box('a'), PREVIOUS.entries, undefined);
  });

  it('commits nothing after an older manifest when a container failed (issue #631)', async () => {
    const steps = scripted_steps({ a: new Error('delta refused') });
    const { store, backup } = harness([box('a')], steps);
    store.latest = { manifest: PREVIOUS, unreadable_keys: ['damaged.json'] };

    const result = await backup();

    expect(store.saved_manifests).toEqual([]);
    expect(store.saved_cursors).toEqual([]);
    expect(result.summary).toMatchObject({
      unreadable_keys: ['damaged.json'],
      healthy: false,
      no_snapshot_reason: undefined,
    });
  });

  it('commits nothing when the run is interrupted inside a container', async () => {
    const steps = scripted_steps({ a: { complete: false, objects_stored: 1 } });
    const { store, backup } = harness([box('a')], steps);

    const result = await backup();

    expect(result.interrupted).toBe(true);
    expect(store.saved_manifests).toEqual([]);
    expect(store.saved_cursors).toEqual([]);
  });

  it('returns the empty summary without opening a context when cancelled up front', async () => {
    const { create, leases, backup } = harness([box('a')]);

    const result = await backup({ should_interrupt: () => true });

    expect(result).toEqual({
      mailbox_id: 'owner@example.test',
      snapshot: undefined,
      interrupted: true,
      summary: 'empty',
    });
    expect(create).not.toHaveBeenCalled();
    expect(leases.requests).toEqual([]);
  });

  it('reports a first run with nothing to back up as no content', async () => {
    const { store, backup } = harness([box('a')]);

    const result = await backup();

    expect(store.saved_manifests).toEqual([]);
    expect(store.saved_cursors).toHaveLength(1);
    expect(result.summary).toMatchObject({ no_snapshot_reason: 'no_content' });
  });
});
