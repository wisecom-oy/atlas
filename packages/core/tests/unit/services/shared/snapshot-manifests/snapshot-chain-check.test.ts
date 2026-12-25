import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SnapshotChainGapError,
  UnreadableContentError,
  type SnapshotChainLink,
} from '@wisecom/atlas-types';
import {
  find_missing_chain_links,
  SnapshotChainCheck,
  type LinkedManifest,
} from '@/services/shared/snapshot-manifests/snapshot-chain-check';
import { logger } from '@/utils/logger';

/** Issue #1217: which missing snapshots are a gap, a suspicion, or none of a chain's concern. */
const TARGET = { workload: 'Example', snapshot_id: 'c' };

const key_of = (id: string): string => `manifests/owner/${id}.json`;

/** An owner whose rows hold these links, newest first. */
function listing(links: Record<string, string | null | undefined>, unreadable: string[] = []) {
  return {
    summaries: Object.entries(links).map(([snapshot_id, builds_on]) => ({
      snapshot_id,
      manifest_key: key_of(snapshot_id),
      ...(builds_on !== undefined && { builds_on }),
    })),
    unreadable_keys: unreadable.map(key_of),
  };
}

function check_of(owner: ReturnType<typeof listing>, chain: LinkedManifest[]): SnapshotChainCheck {
  const check = new SnapshotChainCheck(owner);
  for (const manifest of chain) check.add(manifest);
  return check;
}

afterEach(() => vi.restoreAllMocks());

describe('SnapshotChainCheck', () => {
  it('names a missing snapshot and the key its manifest had', () => {
    const check = check_of(listing({ c: 'b', a: null }), [
      { snapshot_id: 'c', builds_on: 'b' },
      { snapshot_id: 'a', builds_on: null },
    ]);

    const settle = (): unknown => check.settle(TARGET);
    expect(settle).toThrow(SnapshotChainGapError);
    expect(settle).toThrow(
      expect.objectContaining({
        code: 'ATLAS_CONTENT_UNREADABLE',
        missing_snapshot_ids: ['b'],
        unreadable_keys: [key_of('b')],
      }),
    );
    expect(check.settle(TARGET, { allow_incomplete: true })).toEqual({
      missing_snapshot_ids: ['b'],
    });
  });

  it('looks no further than the start of the chain', () => {
    const check = check_of(listing({ c: null, b: 'gone' }), [
      { snapshot_id: 'c', builds_on: null },
      { snapshot_id: 'b', builds_on: 'gone' },
    ]);

    expect(check.settle(TARGET)).toEqual({});
  });

  it('counts a listed manifest as present although it is damaged', () => {
    const check = check_of(listing({ c: 'b', a: null }, ['b']), [
      { snapshot_id: 'c', builds_on: 'b' },
      { snapshot_id: 'a', builds_on: null },
    ]);

    expect(check.settle(TARGET)).toEqual({});
  });

  it('warns instead of refusing when the row has no link to confirm the gap', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const check = check_of(listing({ c: undefined, a: null }), [
      { snapshot_id: 'c', builds_on: 'b' },
      { snapshot_id: 'a', builds_on: null },
    ]);

    expect(check.settle(TARGET)).toEqual({ chain_unverified: true });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('may be incomplete'));
  });

  it('says without a warning that a chain with an unrecorded link could not be checked', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const check = check_of(listing({ c: 'b', b: undefined }), [
      { snapshot_id: 'c', builds_on: 'b' },
      { snapshot_id: 'b' },
    ]);

    expect(check.settle(TARGET)).toEqual({ chain_unverified: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives a baseline the link that its chain has left', () => {
    const folded = new Set(['a', 'b']);
    const start = { snapshot_id: 'a', builds_on: null };
    const linked = (builds_on?: string): LinkedManifest => ({ snapshot_id: 'c', builds_on });
    const owner = listing({ c: 'b', b: 'a', a: null });

    expect(check_of(owner, [linked('b'), start]).baseline_link(folded, [])).toEqual({
      builds_on: null,
    });
    expect(check_of(owner, [linked('gone'), start]).baseline_link(folded, [])).toEqual({
      builds_on: 'gone',
    });
    expect(check_of(owner, [linked(), start]).baseline_link(folded, [])).toEqual({});
    expect(check_of(owner, [linked('b'), start]).baseline_link(folded, ['a', 'x'])).toEqual({
      builds_on: null,
      replaced_snapshot_ids: ['a'],
    });
  });
});

describe('find_missing_chain_links', () => {
  const never_read = vi.fn(async (): Promise<SnapshotChainLink | undefined> => undefined);

  it('reads nothing while the rows show no gap', async () => {
    const owner = listing({ d: 'c', c: undefined, b: 'a', a: null, old: 'gone' });

    expect(await find_missing_chain_links(owner, never_read)).toEqual([]);
    expect(never_read).not.toHaveBeenCalled();
  });

  it('trusts the manifest over a row that a killed prune left behind it', async () => {
    const owner = listing({ c: 'b' });

    expect(await find_missing_chain_links(owner, async () => ({ builds_on: null }))).toEqual([]);
    expect(await find_missing_chain_links(owner, async () => ({ builds_on: 'b' }))).toEqual(['b']);
  });

  it('trusts the row when the manifest cannot be read', async () => {
    const damaged = async (): Promise<never> => {
      throw new UnreadableContentError('damaged');
    };

    expect(await find_missing_chain_links(listing({ c: 'b' }), damaged)).toEqual(['b']);
  });

  it('leaves out what the baseline at the start of the chain replaced', async () => {
    const links: Record<string, SnapshotChainLink> = {
      [key_of('d')]: { builds_on: 'a' },
      [key_of('c')]: { builds_on: null, replaced_snapshot_ids: ['a'] },
    };

    const owner = listing({ d: 'a', c: null });
    expect(await find_missing_chain_links(owner, async (key) => links[key])).toEqual([]);
  });
});
