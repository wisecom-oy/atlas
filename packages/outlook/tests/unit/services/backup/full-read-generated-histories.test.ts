import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncOptions } from '@wisecom/atlas-types';
import { SimulatedMailbox } from './simulated-mailbox.fixtures';
import { SimulatedBackupChain } from './simulated-backup-chain.fixtures';

/** Issue #1165: runs of every kind over generated histories, then a check by the mailbox itself. */

const FOLDERS = ['f1', 'f2', 'f3'];
const HISTORIES = 40;
const RUNS = 8;
/** Many generated runs take seconds, and more on a busy machine. */
const GENERATED_RUNS_TIMEOUT = 60_000;

/** A small deterministic generator, so a failing history can be named by its seed. */
function random_below(seed: number): (limit: number) => number {
  let state = seed * 2_654_435_761 + 1;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 1) >>> 0;
    return (state >>> 8) % limit;
  };
}

function change_mailbox(mailbox: SimulatedMailbox, below: (limit: number) => number): void {
  for (let change = 0; change < 3; change++) {
    const message_id = `m${below(6)}`;
    if (below(3) === 0) mailbox.delete(message_id);
    else mailbox.put(message_id, FOLDERS[below(FOLDERS.length)]!);
  }
  if (below(4) === 0) mailbox.expire_link(FOLDERS[below(FOLDERS.length)]!);
}

/** Runs that may be full, filtered, or fail on one message, each after some changes. */
async function mixed_history(seed: number) {
  const below = random_below(seed);
  const mailbox = new SimulatedMailbox(FOLDERS);
  const chain = new SimulatedBackupChain(mailbox);
  for (let run = 0; run < RUNS; run++) {
    change_mailbox(mailbox, below);
    const options: SyncOptions = {
      ...(below(3) === 0 && { force_full: true }),
      ...(below(4) === 0 && { folder_filter: [FOLDERS[below(FOLDERS.length)]!] }),
    };
    const failing = below(2) === 0 ? `fetch_mime m${below(6)}` : undefined;
    await chain.backup(options, (request) => {
      if (request === failing) throw new Error('failed once');
    });
  }
  change_mailbox(mailbox, below);
  return { mailbox, chain };
}

describe(
  'the newest snapshot after runs of every kind (#1165)',
  { timeout: GENERATED_RUNS_TIMEOUT },
  () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 0, 1));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('holds every message of the mailbox after a complete run', async () => {
      for (let seed = 1; seed <= HISTORIES; seed++) {
        const { mailbox, chain } = await mixed_history(seed);
        await chain.backup();
        const { messages } = await chain.newest();
        const missing = mailbox.contents().filter((message) => !messages.includes(message));
        expect(missing, `seed ${seed}`).toEqual([]);
      }
    });

    it('holds exactly the messages of the mailbox after a complete full run', async () => {
      for (let seed = 1; seed <= HISTORIES; seed++) {
        const { mailbox, chain } = await mixed_history(seed);
        await chain.backup({ force_full: true });
        const newest = await chain.newest();
        expect(newest.messages, `seed ${seed}`).toEqual(mailbox.contents());
        expect(newest.listed_count, `seed ${seed}`).toBe(newest.messages.length);
      }
    });
  },
);
