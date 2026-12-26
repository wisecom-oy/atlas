import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assert_refused,
  assert_whole,
  back_up_each,
  lose_manifest,
} from '@wisecom/atlas-types/testing/snapshot-chain/chain-rig';
import { outlook_chain_rig, RECOVERABLE_FOLDER } from './snapshot-chain-rig.fixtures';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

/** Loses the middle one of three snapshots and returns the rig with the lost id. */
async function mailbox_with_a_gap() {
  const rig = outlook_chain_rig();
  const ids = await back_up_each(rig, ['a', 'b', 'c']);
  await lose_manifest(rig, ids[1]!);
  return { rig, ids, lost: ids[1]! };
}

describe('an Outlook backup after a gap that reads less than the whole mailbox (issue #1217)', () => {
  it('stays on the missing snapshot when limited to a folder, and says why', async () => {
    const { rig, lost } = await mailbox_with_a_gap();

    const limited = await rig.back_up({ folder_filter: ['f1'] });

    expect(limited.warnings.join('\n')).toContain(
      'earlier runs captured folders this one left out',
    );
    await assert_refused(rig, limited.id, lost);
    await assert_whole(rig, (await rig.back_up()).id, ['a', 'b', 'c']);
  });

  it('stays on the missing snapshot when a folder could not be read', async () => {
    const { rig, lost } = await mailbox_with_a_gap();
    rig.refused_requests.add('fetch_delta f2');

    const failed = await rig.back_up();

    expect(failed.warnings.join('\n')).toContain('did not read every folder in full');
    await assert_refused(rig, failed.id, lost);
    rig.refused_requests.clear();
    await assert_whole(rig, (await rig.back_up()).id, ['a', 'b', 'c']);
  });

  it('stays on the missing snapshot when junk mail was captured before and is left out', async () => {
    const { rig, lost } = await mailbox_with_a_gap();

    const narrower = await rig.back_up({ exclude_junk: true });

    await assert_refused(rig, narrower.id, lost);
  });

  it('needs Recoverable Items again when an earlier run captured them', async () => {
    const rig = outlook_chain_rig();
    rig.put('a');
    rig.mailbox.put('purged', RECOVERABLE_FOLDER);
    const first = await rig.back_up({ include_recoverable_items: true });
    const [second, third] = await back_up_each(rig, ['b', 'c']);
    await lose_manifest(rig, second!);

    await assert_refused(rig, (await rig.back_up()).id, second!);
    const healed = await rig.back_up({ include_recoverable_items: true });

    expect((await rig.read_manifest(healed.id))?.builds_on).toBeNull();
    const { messages } = await rig.save_snapshot(healed.id, { include_recoverable_items: true });
    expect(messages).toEqual(['a', 'b', 'c', 'purged']);
    expect(third).not.toBe(first.id);
  });

  it('takes what is left of the mailbox when asked, and names the missing snapshot', async () => {
    const { rig, lost } = await mailbox_with_a_gap();

    const restored = await rig.restore_mailbox({ allow_incomplete: true });
    const saved = await rig.save_mailbox({ allow_incomplete: true });

    expect(restored).toMatchObject({ restored_count: 2, missing_snapshot_ids: [lost] });
    expect(saved.result.missing_snapshot_ids).toEqual([lost]);
    expect(saved.messages).toEqual(['a', 'c']);
  });
});
