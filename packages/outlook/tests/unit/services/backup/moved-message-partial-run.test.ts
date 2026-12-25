import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAULTS, graph_error } from './run-faults.fixtures';
import { SimulatedMailbox } from './simulated-mailbox.fixtures';
import { SimulatedBackupChain } from './simulated-backup-chain.fixtures';

/**
 * Issue #1156. A run that did not finish every folder recorded a moved message in its new folder
 * and withheld the old folder's removal. The next complete run recorded that removal alone, and it
 * hid the message in every older manifest, the new folder's entry included.
 */

const WALK_ORDERS = [
  ['inbox', 'archive', 'other'],
  ['archive', 'inbox', 'other'],
  ['other', 'inbox', 'archive'],
];

/** One run per request of a run takes seconds on a busy machine. */
const FAULT_SWEEP_TIMEOUT = 60_000;

/** A mailbox backed up once, then changed: one message moved, one deleted, one new. */
async function changed_since_first_backup(walk_order: readonly string[]) {
  const mailbox = new SimulatedMailbox(walk_order);
  mailbox.put('moved', 'inbox');
  mailbox.put('deleted', 'inbox');
  mailbox.put('kept', 'inbox');
  mailbox.put('old', 'other');
  const chain = new SimulatedBackupChain(mailbox);
  await chain.backup();
  mailbox.move('moved', 'archive');
  mailbox.delete('deleted');
  mailbox.put('new', 'other');
  return { mailbox, chain };
}

async function requests_of_a_run(walk_order: readonly string[]): Promise<number> {
  const { chain } = await changed_since_first_backup(walk_order);
  let count = 0;
  await chain.backup({}, () => void ++count);
  return count;
}

describe('a message moved between folders when a run does not finish (#1156)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 0, 1));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays in the newest snapshot after the next complete run', async () => {
    const { mailbox, chain } = await changed_since_first_backup(WALK_ORDERS[0]!);

    await chain.backup({}, (request) => {
      if (request === 'fetch_mime new') throw graph_error(404);
    });
    expect((await chain.newest()).messages).toContain('moved@archive');

    await chain.backup();
    expect((await chain.newest()).messages).toEqual(mailbox.contents());
  });

  it('is hidden once it is deleted from its new folder', async () => {
    const { mailbox, chain } = await changed_since_first_backup(WALK_ORDERS[0]!);
    await chain.backup({}, (request) => {
      if (request === 'fetch_mime new') throw graph_error(404);
    });
    mailbox.delete('moved');

    await chain.backup();

    expect((await chain.newest()).messages).toEqual(mailbox.contents());
  });

  describe.each(WALK_ORDERS)(
    'walking %s, %s, %s',
    { timeout: FAULT_SWEEP_TIMEOUT },
    (...walk_order) => {
      it.each(FAULTS)('survives $name at every request of the run', async ({ arm }) => {
        const requests = await requests_of_a_run(walk_order);
        expect(requests).toBeGreaterThan(20);

        for (let at = 1; at <= requests; at++) {
          const { mailbox, chain } = await changed_since_first_backup(walk_order);
          const { options, gate } = arm(at);

          await chain.backup(options, gate);
          const after_fault = await chain.newest();
          expect(after_fault.messages.join(), `after the fault at ${at}`).toContain('moved@');

          await chain.backup();
          const after_complete_run = await chain.newest();
          expect(after_complete_run.messages, `after the run following ${at}`).toEqual(
            mailbox.contents(),
          );
          expect(after_complete_run.listed_count).toBe(after_complete_run.messages.length);

          mailbox.put('later', 'other');
          await chain.backup();
          expect((await chain.newest()).messages, `one run later, ${at}`).toEqual(
            mailbox.contents(),
          );
        }
      });
    },
  );
});
