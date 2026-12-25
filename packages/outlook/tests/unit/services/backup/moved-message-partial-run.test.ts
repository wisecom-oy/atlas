import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError, type SyncOptions } from '@wisecom/atlas-types';
import { SimulatedMailbox, type RequestGate } from './simulated-mailbox.fixtures';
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

function graph_error(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { statusCode: status });
}

/** How one request goes wrong, and what the rest of the run then sees. */
interface Fault {
  readonly name: string;
  /** The options and gate of a run whose request number `at` meets the fault. */
  readonly arm: (at: number) => { options: SyncOptions; gate: RequestGate };
}

function failing_once(name: string, make_error: () => Error): Fault {
  return {
    name,
    arm: (at) => {
      let count = 0;
      const gate = (): void => {
        if (++count === at) throw make_error();
      };
      return { options: {}, gate };
    },
  };
}

const FAULTS: readonly Fault[] = [
  failing_once('a 404', () => graph_error(404)),
  failing_once('a 400', () => graph_error(400)),
  failing_once('a 403', () => graph_error(403)),
  failing_once(
    'a Graph outage',
    () => new GraphUnavailableError('down', { retries: 12, elapsed_ms: 0 }),
  ),
  {
    name: 'a kill',
    arm: (at) => {
      let count = 0;
      const gate = (): void => {
        if (++count >= at) throw new Error('process is gone');
      };
      return { options: {}, gate };
    },
  },
  {
    name: 'a graceful stop',
    arm: (at) => {
      let count = 0;
      const gate = (): void => void ++count;
      return { options: { should_interrupt: () => count >= at }, gate };
    },
  },
];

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

  describe.each(WALK_ORDERS)('walking %s, %s, %s', (...walk_order) => {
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
        expect((await chain.newest()).messages, `one run later, ${at}`).toEqual(mailbox.contents());
      }
    });
  });
});
