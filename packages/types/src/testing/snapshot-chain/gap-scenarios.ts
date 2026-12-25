import assert from 'node:assert/strict';
import { ObjectLockRetainedError } from '@/errors/atlas-errors';
import {
  assert_refused,
  assert_whole,
  back_up_each,
  lose_manifest,
  type ChainScenario,
} from '@/testing/snapshot-chain/chain-rig';

const names_missing = (warnings: readonly string[], id: string): boolean =>
  warnings.some((warning) => warning.includes(id));

/** What a lost manifest does to reads, and how the next backup makes up for it (issue #1217). */
export const GAP_SCENARIOS: readonly ChainScenario[] = [
  {
    name: 'links every snapshot to the one before it and reports nothing on a whole chain',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      const links = await Promise.all(ids.map(rig.read_manifest));
      assert.deepEqual(
        links.map((manifest) => manifest?.builds_on),
        [null, ids[0], ids[1]],
      );
      await assert_whole(rig, ids[2]!, ['a', 'b', 'c']);
    },
  },
  {
    name: 'still restores a snapshot older than the missing one',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await lose_manifest(rig, ids[1]!);
      await assert_whole(rig, ids[0]!, ['a']);
      await assert_refused(rig, ids[2]!, ids[1]!);
    },
  },
  {
    name: 'takes what is left when asked, and names the missing snapshot',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await lose_manifest(rig, ids[1]!);
      const options = { allow_incomplete: true };
      assert.deepEqual(await rig.items_of(ids[2]!, options), ['a', 'c']);
      const report = await rig.restore(ids[2]!, options);
      assert.deepEqual(report.missing_snapshot_ids, [ids[1]]);
      assert.equal(report.chain_unverified, undefined);
    },
  },
  ...([0, 1].map((lost) => ({
    name: `reads in full after losing snapshot ${lost}, restores every item, then goes on from there`,
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await lose_manifest(rig, ids[lost]!);
      rig.put('d');
      const healed = await rig.back_up();
      assert.ok(names_missing(healed.warnings, ids[lost]!));
      assert.equal((await rig.read_manifest(healed.id))?.builds_on, null);
      await assert_whole(rig, healed.id, ['a', 'b', 'c', 'd']);
      rig.put('e');
      const next = await rig.back_up();
      assert.deepEqual(next.warnings, []);
      assert.equal((await rig.read_manifest(next.id))?.entries.length, 1);
      await assert_whole(rig, next.id, ['a', 'b', 'c', 'd', 'e']);
    },
  })) satisfies ChainScenario[]),
  {
    name: 'closes the gap in a run that finds nothing changed, and leaves out what was deleted',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      rig.remove('a');
      const removal = await rig.back_up();
      await lose_manifest(rig, removal.id);
      const healed = await rig.back_up();
      await assert_whole(rig, healed.id, ['b', 'c']);
      assert.notEqual(healed.id, ids[2]);
    },
  },
  {
    name: 'reports a chain with a missing snapshot as not up to date until a backup closes it',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      assert.equal((await rig.status()).is_up_to_date, true);
      await lose_manifest(rig, ids[1]!);
      assert.equal((await rig.status()).is_up_to_date, false);
      await rig.back_up();
      assert.equal((await rig.status()).is_up_to_date, true);
    },
  },
  {
    name: 'leaves no gap when the newest snapshot is deleted',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await rig.delete_snapshot(ids[2]!);
      await assert_whole(rig, ids[1]!, ['a', 'b']);
      await assert_whole(rig, (await rig.back_up()).id, ['a', 'b', 'c']);
    },
  },
  {
    name: 'starts a new chain after an erasure that Object Lock left a snapshot of',
    run: async (rig): Promise<void> => {
      await back_up_each(rig, ['a', 'b']);
      rig.put('c');
      await rig.bucket.retain_run(new ObjectLockRetainedError('locked'), () => rig.back_up());
      await rig.erase();
      const first = await rig.back_up();
      assert.equal((await rig.read_manifest(first.id))?.builds_on, null);
      await assert_whole(rig, first.id, ['a', 'b', 'c']);
    },
  },
];

/** What only OneDrive and SharePoint do: a file that cannot be stored leaves no entry. */
export const DRIVE_GAP_SCENARIOS: readonly ChainScenario[] = [
  {
    name: 'carries an item it cannot store again over from the older snapshot',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await lose_manifest(rig, ids[1]!);
      const allow = rig.refuse_content('a');
      const healed = await rig.back_up();
      await assert_whole(rig, healed.id, ['a', 'b', 'c']);
      allow();
      rig.remove('a');
      await assert_whole(rig, (await rig.back_up()).id, ['b', 'c']);
    },
  },
  {
    name: 'does not start a chain from a run that was interrupted',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await lose_manifest(rig, ids[1]!);
      let checks = 0;
      const stopped = await rig.back_up({ should_interrupt: () => ++checks > 3 });
      if (stopped.id !== '') await assert_refused(rig, stopped.id, ids[1]!);
      await assert_whole(rig, (await rig.back_up()).id, ['a', 'b', 'c']);
    },
  },
];
