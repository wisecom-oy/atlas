import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manifest } from '@wisecom/atlas-types';
import { id_sets_of_manifest } from '@/services/catalog/snapshot-id-sets';
import { LegacyIdSetBuilder } from '@/services/catalog/legacy-id-placement';
import { LiveMessageIndex } from '@/services/catalog/live-message-index';
import { fold_outlook_baseline } from '@/services/retention/baseline-fold';
import { merge_snapshot_entries } from '@/services/shared/manifest-entry-merger';
import { SimulatedBackupChain } from '../backup/simulated-backup-chain.fixtures';
import { SimulatedMailbox } from '../backup/simulated-mailbox.fixtures';

/**
 * Issue #1156. The merge, the prune's fold and the hashed counts apply one rule in different ways.
 * These chains come from real runs over generated histories of moves, deletions and failures.
 */

const FOLDERS = ['f1', 'f2', 'f3'];
const CHAINS = 100;
const RUNS = 9;
/** A hundred generated chains take seconds, and more on a busy machine. */
const GENERATED_CHAINS_TIMEOUT = 60_000;

/** A small deterministic generator, so a failing chain can be named by its seed. */
function random_below(seed: number): (limit: number) => number {
  let state = seed * 2_654_435_761 + 1;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 1) >>> 0;
    return (state >>> 8) % limit;
  };
}

interface GeneratedChain {
  /** Newest first. */
  readonly manifests: Manifest[];
  readonly mailbox: SimulatedMailbox;
}

/** Changes a mailbox at random between runs, some of which fail one message. The last completes. */
async function generated_chain(seed: number): Promise<GeneratedChain> {
  const below = random_below(seed);
  const mailbox = new SimulatedMailbox(FOLDERS);
  const chain = new SimulatedBackupChain(mailbox);
  for (let run = 0; run < RUNS; run++) {
    for (let change = 0; change < 3; change++) {
      const message_id = `m${below(6)}`;
      if (below(4) === 0) mailbox.delete(message_id);
      else mailbox.put(message_id, FOLDERS[below(FOLDERS.length)]!);
    }
    mailbox.put('changes-every-run', 'f3');
    const fails = run > 0 && run < RUNS - 1 && below(2) === 0;
    const failing = `fetch_mime ${below(2) === 0 ? 'changes-every-run' : `m${below(6)}`}`;
    await chain.backup({}, (request) => {
      if (fails && request === failing) throw new Error('failed once');
    });
  }
  return { manifests: await chain.manifests(), mailbox };
}

/** The manifest as a release before #1156 wrote it. */
function without_removal_folders(manifest: Manifest): Manifest {
  const { removed_object_runs: _runs, unfinished_folder_ids: _folders, ...legacy } = manifest;
  return legacy;
}

/** The message count at every snapshot, newest first, as a summary write computes it. */
function counted(manifests: readonly Manifest[]): number[] {
  const legacy = new LegacyIdSetBuilder();
  manifests.forEach((manifest, i) => legacy.add(String(i), manifest));
  const placed_sets = legacy.result();
  const live = new LiveMessageIndex();
  const counts: number[] = [];
  for (let i = manifests.length - 1; i >= 0; i--) {
    live.apply(placed_sets.get(String(i)) ?? id_sets_of_manifest(manifests[i]!));
    counts.unshift(live.size);
  }
  return counts;
}

/**
 * Whether a run after the last one that recorded the message reported it gone. No run does for a
 * message captured by a run that did not save its folder's link and deleted before the next.
 */
function was_reported_gone(manifests: readonly Manifest[], message: string): boolean {
  const object_id = message.split('@')[0]!;
  const holder = manifests.findIndex((m) => m.entries.some((e) => e.object_id === object_id));
  return manifests.slice(0, holder).some((m) => m.removed_object_ids?.includes(object_id));
}

function placed(manifests: readonly Manifest[]): string[] {
  return merge_snapshot_entries(manifests)
    .map((entry) => `${entry.object_id}@${entry.folder_id}`)
    .sort();
}

const VARIANTS = [
  { name: 'removals with their folder', prepare: (chain: Manifest[]) => chain },
  {
    name: 'removals without their folder',
    prepare: (chain: Manifest[]) => chain.map(without_removal_folders),
  },
  {
    name: 'older removals without their folder and newer ones with it',
    prepare: (chain: Manifest[]) =>
      chain.map((manifest, i) => (i < 3 ? manifest : without_removal_folders(manifest))),
  },
];

describe.each(VARIANTS)(
  'a chain of $name',
  { timeout: GENERATED_CHAINS_TIMEOUT },
  ({ prepare }) => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 0, 1));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows every message where it is, and no deleted one that a run reported gone', async () => {
      for (let seed = 1; seed <= CHAINS; seed++) {
        const { manifests, mailbox } = await generated_chain(seed);
        const chain = prepare(manifests);
        const extra = placed(chain).filter((message) => !mailbox.contents().includes(message));
        expect(
          placed(chain).filter((message) => !extra.includes(message)),
          `seed ${seed}`,
        ).toEqual(mailbox.contents());
        for (const message of extra)
          expect(was_reported_gone(chain, message), `seed ${seed}, ${message}`).toBe(false);
      }
    });

    it('counts at every snapshot what the merge returns there', async () => {
      for (let seed = 1; seed <= CHAINS; seed++) {
        const chain = prepare((await generated_chain(seed)).manifests);
        expect(counted(chain), `seed ${seed}`).toEqual(
          chain.map((_manifest, at) => placed(chain.slice(at)).length),
        );
      }
    });

    it('reads and counts the same after a prune, whichever older manifests Object Lock keeps', async () => {
      for (let seed = 1; seed <= CHAINS; seed++) {
        const chain = prepare((await generated_chain(seed)).manifests);
        const below = random_below(seed + CHAINS);
        const cut = 1 + below(chain.length - 1);
        const retained = chain.slice(cut + 1).filter(() => below(3) === 0);
        const pruned = [
          ...chain.slice(0, cut),
          fold_outlook_baseline(chain.slice(cut)),
          ...retained,
        ];
        for (let at = 0; at <= cut; at++) {
          expect(placed(pruned.slice(at)), `seed ${seed}, snapshot ${at} of ${cut}`).toEqual(
            placed(chain.slice(at)),
          );
        }
        expect(counted(pruned).slice(0, cut + 1), `seed ${seed}, counted`).toEqual(
          chain.slice(0, cut + 1).map((_manifest, at) => placed(chain.slice(at)).length),
        );
      }
    });
  },
);
