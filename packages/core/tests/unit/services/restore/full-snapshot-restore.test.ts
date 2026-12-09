import { describe, expect, it, vi } from 'vitest';
import type { OperationProgressEvent } from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { restore_full_snapshot } from '@/services/restore/full-snapshot-restore';
import type { FullSnapshotRestoreOptions } from '@/services/restore/full-snapshot-restore-target';
import {
  item,
  item_rig,
  manifest_of,
  phases_of,
  type ItemManifest,
} from './full-snapshot-restore-rig';

function harness(manifest: ItemManifest | undefined): {
  readonly rig: ReturnType<typeof item_rig>;
  readonly leases: ReturnType<typeof stub_owner_leases>;
  readonly destroy: ReturnType<typeof vi.fn>;
  readonly create_readonly: ReturnType<typeof vi.fn>;
  readonly restore: (
    options: Partial<FullSnapshotRestoreOptions>,
    entry_ids?: readonly string[],
  ) => ReturnType<typeof restore_full_snapshot>;
} {
  const rig = item_rig(manifest);
  const leases = stub_owner_leases();
  const { ctx } = stub_tenant_context();
  const destroy = vi.fn();
  Object.assign(ctx, { destroy });
  const tenant_factory = tenant_factory_for(ctx);
  const create_readonly = vi.spyOn(tenant_factory, 'create_readonly');
  const restore = (
    options: Partial<FullSnapshotRestoreOptions>,
    entry_ids?: readonly string[],
  ): ReturnType<typeof restore_full_snapshot> =>
    restore_full_snapshot({ tenant_factory, leases: leases.leases }, rig.target, {
      tenant_id: 'tenant-1',
      mailbox_id: 'Owner@Example.test',
      options: { snapshot_id: 'snap-1', ...options },
      entry_ids,
    });
  return { rig, leases, destroy, create_readonly, restore };
}

describe('restore_full_snapshot', () => {
  it('restores every entry of a full restore under the source mailbox lease', async () => {
    const entries = [item('i1', 'box-a'), item('i2', 'box-b'), item('i1', 'box-a')];
    const { rig, leases, destroy, restore } = harness(manifest_of(entries));
    const events: OperationProgressEvent[] = [];

    const outcome = await restore({ on_progress: (event) => events.push(event) });

    expect(outcome).toEqual({
      restored: 2,
      skipped: 1,
      containers_created: 0,
      errors: [],
      interrupted: false,
      unmatched_ids: [],
    });
    expect(leases.requests).toEqual([
      { workload: 'calendar', owner_id: 'owner@example.test', operation: 'restore' },
    ]);
    expect(leases.held()).toBe(0);
    expect(destroy).toHaveBeenCalledOnce();
    expect(rig.find_manifest).toHaveBeenCalledWith(
      expect.anything(),
      'owner@example.test',
      'snap-1',
    );
    expect(rig.containers_holding).not.toHaveBeenCalled();
    expect(phases_of(events)).toEqual([
      'discovering',
      'processing',
      'processing',
      'processing',
      'finalizing',
      'completed',
    ]);
  });

  it('writes into the normalized target mailbox and keeps the source for the manifest', async () => {
    const { rig, restore } = harness(manifest_of([item('i1')]));

    await restore({ target_mailbox_id: 'Other@Example.test' });

    expect(rig.map_containers).toHaveBeenCalledWith(
      { tenant_id: 'tenant-1', mailbox_id: 'other@example.test' },
      [{ box_id: 'box-a' }],
    );
    expect(rig.runs[0]).toMatchObject({
      tenant_id: 'tenant-1',
      target_mailbox_id: 'other@example.test',
    });
  });

  it('maps only the containers holding a selected entry and reports unmatched IDs', async () => {
    const entries = [item('i1', 'box-a'), item('i2', 'box-b')];
    const { rig, restore } = harness(manifest_of(entries));

    const outcome = await restore({}, ['i2', 'missing']);

    expect(rig.containers_holding).toHaveBeenCalledWith(
      [{ box_id: 'box-a' }, { box_id: 'box-b' }],
      [entries[1]],
    );
    expect(rig.map_containers).toHaveBeenCalledWith(expect.anything(), [{ box_id: 'box-b' }]);
    expect(outcome).toMatchObject({ restored: 1, unmatched_ids: ['missing'] });
  });

  it('rejects a selection that matches nothing before mapping any container', async () => {
    const { rig, leases, restore } = harness(manifest_of([item('i1')]));

    await expect(restore({}, ['nope'])).rejects.toThrow(NotFoundError);

    expect(rig.map_containers).not.toHaveBeenCalled();
    expect(leases.held()).toBe(0);
  });

  it('names the workload when the mailbox has no such snapshot', async () => {
    const { destroy, restore } = harness(undefined);

    await expect(restore({})).rejects.toThrow(
      new NotFoundError('No calendar snapshot snap-1 found for this mailbox'),
    );
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('puts mapping errors before entry errors and counts created containers', async () => {
    const { rig, restore } = harness(manifest_of([item('i1', 'box-a', 'broken')]));
    rig.map_containers.mockResolvedValueOnce({
      target_by_source: new Map([['box-a', 'target-box-a']]),
      created: 2,
      errors: ['Box z could not be created'],
    });

    const outcome = await restore({});

    expect(outcome.containers_created).toBe(2);
    expect(outcome.errors).toEqual([
      'Box z could not be created',
      'Item i1 failed to restore: write refused',
    ]);
  });

  it('returns an interrupted outcome without opening a context when cancelled up front', async () => {
    const { create_readonly, restore } = harness(manifest_of([item('i1')]));
    const events: OperationProgressEvent[] = [];

    const outcome = await restore({
      should_interrupt: () => true,
      on_progress: (event) => events.push(event),
    });

    expect(outcome).toEqual({
      restored: 0,
      skipped: 0,
      containers_created: 0,
      errors: [],
      interrupted: true,
      unmatched_ids: [],
    });
    expect(create_readonly).not.toHaveBeenCalled();
    expect(phases_of(events)).toEqual(['finalizing', 'interrupted']);
  });

  it('resolves interrupted when the run is aborted during the manifest read', async () => {
    const { rig, leases, restore } = harness(manifest_of([item('i1')]));
    const controller = new AbortController();
    rig.find_manifest.mockImplementationOnce(() => {
      controller.abort(new Error('stopped'));
      return Promise.reject(controller.signal.reason);
    });

    const outcome = await restore({ abort_signal: controller.signal });

    expect(outcome.interrupted).toBe(true);
    expect(outcome.restored).toBe(0);
    expect(leases.held()).toBe(0);
  });
});
