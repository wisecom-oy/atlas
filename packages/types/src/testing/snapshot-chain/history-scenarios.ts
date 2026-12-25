import assert from 'node:assert/strict';
import {
  assert_refused,
  assert_unverified,
  assert_whole,
  back_up_each,
  lose_manifest,
  rewrite_json,
  strip_manifest_link,
  strip_row_links,
  type ChainRig,
  type ChainScenario,
} from '@/testing/snapshot-chain/chain-rig';

const DAY_MS = 86_400_000;

async function created_at(rig: ChainRig, snapshot_id: string): Promise<Date> {
  const manifest = await rig.read_manifest(snapshot_id);
  assert.ok(manifest, `no manifest for ${snapshot_id}`);
  return manifest.created_at;
}

/** Chains no manifest was lost from: pruned, written by older releases, or by an odd clock. */
export const HISTORY_SCENARIOS: readonly ChainScenario[] = [
  {
    name: 'reads no older manifest during a normal backup',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      const older = new Set([ids[0]!, ids[1]!].map(rig.manifest_key));
      const { storage } = rig.bucket;
      const read = storage.get.bind(storage);
      const read_keys: string[] = [];
      storage.get = (key): Promise<Buffer> => {
        read_keys.push(key);
        return read(key);
      };
      rig.put('d');
      await rig.back_up();
      assert.deepEqual(
        read_keys.filter((key) => older.has(key)),
        [],
      );
    },
  },
  {
    name: 'prunes into a baseline that needs no older snapshot',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c', 'd']);
      await rig.prune(await created_at(rig, ids[2]!));
      assert.equal(await rig.read_manifest(ids[1]!), undefined);
      assert.equal((await rig.read_manifest(ids[2]!))?.builds_on, null);
      await assert_whole(rig, ids[2]!, ['a', 'b', 'c']);
      await assert_whole(rig, ids[3]!, ['a', 'b', 'c', 'd']);
      rig.put('e');
      const next = await rig.back_up();
      assert.deepEqual(next.warnings, []);
      await assert_whole(rig, next.id, ['a', 'b', 'c', 'd', 'e']);
    },
  },
  {
    name: 'shows no gap when a prune dies at any write, before or after a rerun',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c', 'd']);
      const before = await created_at(rig, ids[2]!);
      for (let at = 0, finished = false; !finished; at++) {
        ({ finished } = await rig.bucket.kill_at(at, () => rig.prune(before)));
        await assert_whole(rig, ids[2]!, ['a', 'b', 'c']);
        await assert_whole(rig, ids[3]!, ['a', 'b', 'c', 'd']);
      }
      assert.equal(await rig.read_manifest(ids[0]!), undefined);
      assert.deepEqual((await rig.back_up()).warnings, []);
    },
  },
  {
    name: 'keeps naming a snapshot that was missing before the prune',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c', 'd', 'e']);
      await lose_manifest(rig, ids[1]!);
      await rig.prune(await created_at(rig, ids[3]!));
      assert.equal(await rig.read_manifest(ids[2]!), undefined);
      await assert_refused(rig, ids[4]!, ids[1]!);
      await assert_whole(rig, (await rig.back_up()).id, ['a', 'b', 'c', 'd', 'e']);
    },
  },
  {
    name: 'restores a chain that 7.6.1 wrote, and extends it',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      for (const id of ids) await strip_manifest_link(rig, id);
      await strip_row_links(rig);
      await assert_unverified(rig, ids[2]!, ['a', 'b', 'c']);
      rig.put('d');
      const next = await rig.back_up();
      assert.deepEqual(next.warnings, []);
      await assert_unverified(rig, next.id, ['a', 'b', 'c', 'd']);
      await rig.prune(await created_at(rig, ids[2]!));
      await assert_unverified(rig, next.id, ['a', 'b', 'c', 'd']);
      await assert_whole(rig, (await rig.back_up({ force_full: true })).id, ['a', 'b', 'c', 'd']);
    },
  },
  {
    name: 'restores a chain in which 7.6.1 wrote one snapshot between two that have a link',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c']);
      await strip_manifest_link(rig, ids[1]!);
      await strip_row_links(rig);
      await assert_unverified(rig, ids[2]!, ['a', 'b', 'c']);
      const next = await back_up_each(rig, ['d']);
      await assert_unverified(rig, next[0]!, ['a', 'b', 'c', 'd']);
    },
  },
  {
    name: 'shows no gap where a prune of 7.6.1 kept the link of its baseline',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c', 'd']);
      await rig.prune(await created_at(rig, ids[2]!));
      const baseline_key = rig.manifest_key(ids[2]!);
      await rewrite_json(rig, baseline_key, (manifest) => ({ ...manifest, builds_on: ids[1] }));
      await strip_row_links(rig);
      await assert_unverified(rig, ids[3]!, ['a', 'b', 'c', 'd']);
      rig.put('e');
      const next = await rig.back_up();
      assert.deepEqual(next.warnings, []);
      await assert_unverified(rig, next.id, ['a', 'b', 'c', 'd', 'e']);
    },
  },
  {
    name: 'shows no gap where a prune of 7.6.1 kept the link and the summary index is gone',
    run: async (rig): Promise<void> => {
      const ids = await back_up_each(rig, ['a', 'b', 'c', 'd']);
      await rig.prune(await created_at(rig, ids[2]!));
      const baseline_key = rig.manifest_key(ids[2]!);
      await rewrite_json(rig, baseline_key, (manifest) => ({ ...manifest, builds_on: ids[1] }));
      await rig.bucket.storage.delete(rig.snapshot_summary_key);
      await assert_unverified(rig, ids[3]!, ['a', 'b', 'c', 'd']);
      rig.put('e');
      const next = await rig.back_up();
      assert.deepEqual(next.warnings, []);
      await assert_unverified(rig, ids[3]!, ['a', 'b', 'c', 'd']);
      await assert_unverified(rig, next.id, ['a', 'b', 'c', 'd', 'e']);
      await assert_whole(rig, (await rig.back_up({ force_full: true })).id, [
        'a',
        'b',
        'c',
        'd',
        'e',
      ]);
    },
  },
  {
    name: 'shows no gap after a clock ran backwards, before or after a prune',
    run: async (rig): Promise<void> => {
      const [first] = await back_up_each(rig, ['a']);
      rig.move_clock(DAY_MS);
      const [ahead] = await back_up_each(rig, ['b']);
      rig.move_clock(-DAY_MS / 2);
      const [behind] = await back_up_each(rig, ['c']);
      await assert_whole(rig, ahead!, ['a', 'b', 'c']);
      await rig.prune(await created_at(rig, behind!));
      assert.equal(await rig.read_manifest(first!), undefined);
      await assert_whole(rig, ahead!, ['a', 'b', 'c']);
      assert.deepEqual((await rig.back_up()).warnings, []);
    },
  },
  {
    name: 'shows no gap between snapshots of the same instant',
    run: async (rig): Promise<void> => {
      const [first, second] = await back_up_each(rig, ['a', 'b']);
      const instant = (await created_at(rig, first!)).toISOString();
      await rewrite_json(rig, rig.manifest_key(second!), (manifest) => ({
        ...manifest,
        created_at: instant,
      }));
      await rewrite_json(rig, rig.snapshot_summary_key, (summary) => ({
        ...summary,
        snapshots: (summary.snapshots as Record<string, unknown>[]).map((row) => ({
          ...row,
          created_at: instant,
        })),
      }));
      for (const id of [first!, second!]) await assert_whole(rig, id, ['a', 'b']);
      assert.deepEqual((await rig.back_up()).warnings, []);
    },
  },
];
