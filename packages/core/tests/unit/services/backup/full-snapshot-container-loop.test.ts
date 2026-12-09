import { describe, expect, it } from 'vitest';
import type { OperationProgressEvent } from '@wisecom/atlas-types';
import { AuthError } from '@wisecom/atlas-types';
import {
  sync_full_snapshot_containers,
  type ContainerLoopNames,
  type ContainerLoopState,
  type ContainerLoopSteps,
} from '@/services/backup/full-snapshot-container-loop';
import {
  box,
  item,
  ITEM_NAMES,
  recording_reporter,
  scripted_steps,
  synced,
  type Box,
  type Item,
} from './full-snapshot-backup-rig';

const NO_STATE: ContainerLoopState<Item> = { previous_entries: [], read_links: {}, kept_links: {} };

async function run_loop(
  steps: ContainerLoopSteps<Box, Item>,
  boxes: readonly Box[],
  state: ContainerLoopState<Item> = NO_STATE,
  names: ContainerLoopNames = ITEM_NAMES,
): Promise<{
  readonly outcome: Awaited<ReturnType<typeof sync_full_snapshot_containers<Box, Item>>>;
  readonly calls: string[];
  readonly events: OperationProgressEvent[];
}> {
  const { reporter, calls } = recording_reporter();
  const events: OperationProgressEvent[] = [];
  const outcome = await sync_full_snapshot_containers(
    names,
    steps,
    boxes,
    state,
    { on_progress: (event) => events.push(event) },
    reporter,
  );
  return { outcome, calls, events };
}

describe('sync_full_snapshot_containers', () => {
  it('keeps a failed container at its previous state and one entry for an item moved out of it', async () => {
    const steps = scripted_steps({
      a: new Error('delta refused'),
      b: synced([item('moved', 'b')], { delta_link: 'link-b2' }),
    });
    const state: ContainerLoopState<Item> = {
      previous_entries: [item('moved', 'a'), item('stays', 'a')],
      read_links: { a: 'link-a', b: 'link-b' },
      kept_links: { a: 'link-a', b: 'link-b' },
    };

    const { outcome, calls } = await run_loop(steps, [box('a'), box('b')], state);

    expect(outcome.entries.map((e) => `${e.item_id}@${e.box_id}`)).toEqual(['stays@a', 'moved@b']);
    expect(outcome.delta_link_by_container).toEqual({ a: 'link-a', b: 'link-b2' });
    expect(outcome.errors).toEqual(['Box Box a failed: delta refused']);
    expect(calls).toContain('mark_error:0,delta refused');
    expect(steps.sync).toHaveBeenCalledWith(box('b'), [], 'link-b');
  });

  it('marks a row failed for failed items, then for skipped attachments, else done', async () => {
    const steps = scripted_steps({
      a: synced([item('i1')], { errors: ['one', 'two'] }),
      b: synced([item('i2', 'b')], { attachments_skipped: 3, warnings: ['w1'] }),
      c: synced([item('i3', 'c')]),
    });

    const { outcome, calls } = await run_loop(steps, [box('a'), box('b'), box('c')]);

    expect(calls).toEqual(
      expect.arrayContaining([
        'mark_error:0,2 item(s) failed',
        'mark_error:1,3 attachment(s) not captured',
        'mark_done:2,1,0,0',
      ]),
    );
    expect(outcome).toMatchObject({
      objects_stored: 3,
      attachments_skipped: 3,
      warnings: ['w1'],
      errors: ['one', 'two'],
      interrupted: false,
    });
  });

  it('ends the run on a run-fatal error', async () => {
    const error = new AuthError('denied');
    const steps = scripted_steps({ a: error });

    await expect(run_loop(steps, [box('a'), box('b')])).rejects.toBe(error);
    expect(steps.sync).toHaveBeenCalledOnce();
  });

  it('keeps every container after an interrupted sync at its previous state', async () => {
    const steps = scripted_steps({ a: { complete: false, objects_stored: 2 } });
    const state: ContainerLoopState<Item> = {
      previous_entries: [item('i1', 'a'), item('i2', 'b')],
      read_links: {},
      kept_links: { a: 'link-a', b: 'link-b' },
    };

    const { outcome, calls, events } = await run_loop(steps, [box('a'), box('b')], state);

    expect(outcome).toMatchObject({ interrupted: true, objects_stored: 2 });
    expect(outcome.entries.map((e) => e.item_id)).toEqual(['i1', 'i2']);
    expect(outcome.delta_link_by_container).toEqual({ a: 'link-a', b: 'link-b' });
    expect(steps.sync).toHaveBeenCalledOnce();
    expect(calls).toContain('mark_all_pending_interrupted:');
    expect(events.map((event) => event.processed)).toEqual([1]);
  });

  it('reports a container cut short by cancellation only when the workload asks to', async () => {
    let cancelled = false;
    const failing = (): ContainerLoopSteps<Box, Item> => {
      cancelled = false;
      const steps = scripted_steps({}, () => cancelled);
      steps.sync.mockImplementationOnce(() => {
        cancelled = true;
        return Promise.reject(new Error('aborted'));
      });
      return steps;
    };

    const quiet = await run_loop(failing(), [box('a'), box('b')]);
    const reported = await run_loop(failing(), [box('a'), box('b')], NO_STATE, {
      ...ITEM_NAMES,
      progress_after_cancelled_sync: true,
    });

    expect(quiet.outcome).toMatchObject({ interrupted: true, errors: [] });
    expect(quiet.events).toEqual([]);
    expect(reported.outcome).toMatchObject({ interrupted: true, errors: [] });
    expect(reported.events.map((event) => event.processed)).toEqual([1]);
  });
});
