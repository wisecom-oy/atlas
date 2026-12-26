import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnapshotChainGapError, UnreadableObjectsError } from '@wisecom/atlas-types';
import { back_up_each, lose_manifest } from '@wisecom/atlas-types/testing/snapshot-chain/chain-rig';
import { GAP_SCENARIOS } from '@wisecom/atlas-types/testing/snapshot-chain/gap-scenarios';
import { HISTORY_SCENARIOS } from '@wisecom/atlas-types/testing/snapshot-chain/history-scenarios';
import { outlook_chain_rig } from './snapshot-chain-rig.fixtures';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('an Outlook snapshot whose chain lost an older manifest (issue #1217)', () => {
  it.each([0, 1])('refuses restore, save and verify, naming lost snapshot %i', async (lost) => {
    const rig = outlook_chain_rig();
    const ids = await back_up_each(rig, ['a', 'b', 'c']);
    await lose_manifest(rig, ids[lost]!);

    for (const run of [
      rig.restore,
      rig.items_of,
      rig.verify,
      () => rig.restore_mailbox(),
      () => rig.save_mailbox(),
    ]) {
      const refusal = await run(ids[2]!).catch((err: unknown) => err);
      expect(refusal).toBeInstanceOf(UnreadableObjectsError);
      expect(refusal).toBeInstanceOf(SnapshotChainGapError);
      expect((refusal as Error).message).toContain(ids[lost]!);
    }
  });

  it.each(GAP_SCENARIOS)('$name', ({ run }) => run(outlook_chain_rig()));
});

describe('an Outlook chain that lost nothing (issue #1217)', () => {
  it.each(HISTORY_SCENARIOS)('$name', ({ run }) => run(outlook_chain_rig()));
});
