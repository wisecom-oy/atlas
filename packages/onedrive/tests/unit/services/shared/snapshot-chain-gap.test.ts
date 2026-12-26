import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnapshotChainGapError, UnreadableObjectsError } from '@wisecom/atlas-types';
import {
  assert_refused,
  assert_whole,
  back_up_each,
  lose_manifest,
} from '@wisecom/atlas-types/testing/snapshot-chain/chain-rig';
import {
  DRIVE_GAP_SCENARIOS,
  GAP_SCENARIOS,
} from '@wisecom/atlas-types/testing/snapshot-chain/gap-scenarios';
import { HISTORY_SCENARIOS } from '@wisecom/atlas-types/testing/snapshot-chain/history-scenarios';
import { onedrive_chain_rig } from './snapshot-chain-rig.fixtures';

// Snapshots are ordered by the time in their id, so every run gets a second of its own.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a OneDrive snapshot whose chain lost an older manifest (issue #1217)', () => {
  it.each([0, 1])('refuses restore, save and verify, naming lost snapshot %i', async (lost) => {
    const rig = onedrive_chain_rig();
    const ids = await back_up_each(rig, ['a', 'b', 'c']);
    await lose_manifest(rig, ids[lost]!);

    for (const run of [rig.restore, rig.items_of, rig.verify]) {
      const refusal = await run(ids[2]!).catch((err: unknown) => err);
      expect(refusal).toBeInstanceOf(UnreadableObjectsError);
      expect(refusal).toBeInstanceOf(SnapshotChainGapError);
      expect((refusal as Error).message).toContain(ids[lost]!);
    }
  });

  it.each([...GAP_SCENARIOS, ...DRIVE_GAP_SCENARIOS])('$name', ({ run }) =>
    run(onedrive_chain_rig()),
  );

  it('stays open after a backup limited to a folder, which says why', async () => {
    const rig = onedrive_chain_rig();
    const ids = await back_up_each(rig, ['a', 'b', 'c']);
    await lose_manifest(rig, ids[1]!);

    const limited = await rig.back_up({ folder_scope: '/Documents' });

    expect(limited.warnings.join('\n')).toContain('limited to a folder');
    await assert_refused(rig, limited.id, ids[1]!);
    await assert_whole(rig, (await rig.back_up()).id, ['a', 'b', 'c']);
  });
});

describe('a OneDrive chain that lost nothing (issue #1217)', () => {
  it.each(HISTORY_SCENARIOS)('$name', ({ run }) => run(onedrive_chain_rig()));
});
