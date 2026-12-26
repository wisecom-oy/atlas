import { describe, expect, it } from 'vitest';
import type { OperationControlOptions, OperationProgressEvent } from '@wisecom/atlas-types';
import {
  AuthError,
  MailboxNotLicensedError,
  MissingGraphPermissionsError,
  StorageFullError,
} from '@wisecom/atlas-types';
import { restore_full_snapshot_entries } from '@/services/restore/full-snapshot-restore-entry-loop';
import { run_with_abort_signal } from '@/services/shared/graph-traffic/graph-request-context';
import { StorageReadFailure } from '@/services/shared/stored-objects/storage-read-failure';
import { item, item_rig, type Item } from './full-snapshot-restore-rig';

const TARGETS = new Map([
  ['box-a', 'target-box-a'],
  ['box-b', 'target-box-b'],
]);

function missing_grant(): MissingGraphPermissionsError {
  return new MissingGraphPermissionsError('403', {
    permissions: ['Calendars.ReadWrite'],
    status_code: 403,
    graph_code: 'ErrorAccessDenied',
  });
}

function run_loop(
  entries: readonly Item[],
  control: OperationControlOptions = {},
  rig = item_rig(undefined),
  mapping = { target_by_source: TARGETS, created: 0 },
): ReturnType<typeof restore_full_snapshot_entries> {
  return restore_full_snapshot_entries(rig.target.names, rig.steps, entries, mapping, control);
}

describe('restore_full_snapshot_entries', () => {
  it('lists each target container once and reuses it for every entry in it', async () => {
    const rig = item_rig(undefined);
    const entries = [item('i1', 'box-a'), item('i2', 'box-b'), item('i3', 'box-a')];

    const outcome = await run_loop(entries, {}, rig);

    expect(rig.list_existing.mock.calls).toEqual([['target-box-a'], ['target-box-b']]);
    expect(rig.restore_entry.mock.calls.map((call) => call[1])).toEqual([
      'target-box-a',
      'target-box-b',
      'target-box-a',
    ]);
    expect(outcome).toEqual({
      processed: 3,
      restored: 3,
      skipped: 0,
      errors: [],
      interrupted: false,
    });
  });

  it('fails every entry of a container whose listing failed, without listing it again', async () => {
    const rig = item_rig(undefined);
    rig.list_existing.mockRejectedValueOnce(new Error('Graph 503'));

    const outcome = await run_loop([item('i1'), item('i2'), item('i3', 'box-b')], {}, rig);

    expect(rig.list_existing).toHaveBeenCalledTimes(2);
    expect(outcome.errors).toEqual([
      'Item i1 failed to restore: could not list the items in the target box: Graph 503',
      'Item i2 failed to restore: could not list the items in the target box: Graph 503',
    ]);
    expect(outcome.restored).toBe(1);
  });

  it('fails an entry whose source container was not mapped', async () => {
    const outcome = await run_loop([item('i1', 'box-z')]);

    expect(outcome.errors).toEqual([
      'Item i1 failed to restore: source box was not mapped to a target box',
    ]);
    expect(outcome.processed).toBe(1);
  });

  it('counts skips and records the parts a restored entry left out', async () => {
    const outcome = await run_loop([item('i1'), item('i1'), item('i2', 'box-a', 'partial')]);

    expect(outcome).toMatchObject({ restored: 2, skipped: 1 });
    expect(outcome.errors).toEqual(['Item i2 restored without x']);
  });

  it.each([
    ['AuthError', new AuthError('denied')],
    ['MailboxNotLicensedError', new MailboxNotLicensedError('owner@example.test')],
    ['StorageFullError', new StorageFullError()],
  ])('ends the run on %s', async (_name, error) => {
    const rig = item_rig(undefined);
    rig.restore_entry.mockRejectedValueOnce(error);

    await expect(run_loop([item('i1'), item('i2')], {}, rig)).rejects.toBe(error);
    expect(rig.restore_entry).toHaveBeenCalledOnce();
  });

  it('ends the run with the storage error once a stored item cannot be read (issue #1230)', async () => {
    const rig = item_rig(undefined);
    const refused = Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
    rig.restore_entry.mockRejectedValueOnce(new StorageReadFailure(refused));

    await expect(run_loop([item('i1'), item('i2')], {}, rig)).rejects.toBe(refused);
    expect(rig.restore_entry).toHaveBeenCalledOnce();
  });

  it('records the same error for its own item when no storage read raised it', async () => {
    const rig = item_rig(undefined);
    const reset = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    rig.restore_entry.mockRejectedValueOnce(reset);

    const outcome = await run_loop([item('i1'), item('i2')], {}, rig);

    expect(outcome).toMatchObject({ restored: 1, errors: ['Item i1 failed to restore: aborted'] });
  });

  it('stops before the next entry once an interrupt is requested', async () => {
    let checks = 0;
    const outcome = await run_loop([item('i1'), item('i2'), item('i3')], {
      should_interrupt: () => ++checks > 1,
    });

    expect(outcome).toMatchObject({ processed: 1, restored: 1, interrupted: true });
  });

  it('stops before any entry when the abort signal already fired', async () => {
    const controller = new AbortController();
    controller.abort();

    const outcome = await run_loop([item('i1')], { abort_signal: controller.signal });

    expect(outcome).toMatchObject({ processed: 0, interrupted: true });
  });

  it('ends interrupted, not failed, when a write is cut short by cancellation (issue #673)', async () => {
    const rig = item_rig(undefined);
    const controller = new AbortController();
    rig.restore_entry.mockImplementationOnce(() => {
      controller.abort(new Error('stopped'));
      return Promise.reject(new Error('write cut short'));
    });
    const events: OperationProgressEvent[] = [];

    // The signal reaches the loop only through the run's Graph context, as run_cancellable
    // publishes it, so the check before each entry cannot see it.
    const outcome = await run_with_abort_signal(controller.signal, () =>
      run_loop([item('i1'), item('i2')], { on_progress: (event) => events.push(event) }, rig),
    );

    expect(outcome).toEqual({
      processed: 1,
      restored: 0,
      skipped: 0,
      errors: [],
      interrupted: true,
    });
    expect(rig.restore_entry).toHaveBeenCalledOnce();
    expect(events).toEqual([]);
  });

  it('names an entry refused in a mailbox that accepted another write (issue #1161)', async () => {
    const rig = item_rig(undefined);
    rig.restore_entry.mockRejectedValueOnce(missing_grant());

    const outcome = await run_loop([item('i1'), item('i2')], {}, rig);

    expect(outcome.restored).toBe(1);
    expect(outcome.errors).toEqual([
      'Item i1 failed to restore: Microsoft Graph refused this write with 403 ErrorAccessDenied',
    ]);
  });

  it('names a refused entry when the restore created its container (issue #1161)', async () => {
    const rig = item_rig(undefined);
    rig.restore_entry.mockRejectedValue(missing_grant());

    const outcome = await run_loop([item('i1')], {}, rig, {
      target_by_source: TARGETS,
      created: 1,
    });

    expect(outcome.errors).toHaveLength(1);
  });

  it('ends with the missing grant when every entry was refused (issue #1161)', async () => {
    const rig = item_rig(undefined);
    rig.restore_entry.mockRejectedValue(missing_grant());

    await expect(run_loop([item('i1'), item('i2')], {}, rig)).rejects.toMatchObject({
      code: 'ATLAS_AUTH_DENIED',
    });
  });

  it('ends the run on a missing grant met while listing a container', async () => {
    const rig = item_rig(undefined);
    rig.list_existing.mockRejectedValue(missing_grant());

    await expect(run_loop([item('i1'), item('i2')], {}, rig)).rejects.toMatchObject({
      code: 'ATLAS_AUTH_DENIED',
    });
    expect(rig.list_existing).toHaveBeenCalledOnce();
  });
});
