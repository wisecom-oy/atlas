import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncOptions } from '@wisecom/atlas-types';
import { FAULTS, graph_error } from './run-faults.fixtures';
import { SimulatedMailbox } from './simulated-mailbox.fixtures';
import { SimulatedBackupChain } from './simulated-backup-chain.fixtures';

/**
 * Issue #1165. A full read lists what exists and starts new delta links, so a message deleted
 * before it was never reported as removed and stayed in every later snapshot.
 */

const FOLDERS = ['inbox', 'archive', 'other'];
const FULL: SyncOptions = { force_full: true };

/** A mailbox backed up once, then changed: one message moved, one deleted, one new. */
async function changed_since_first_backup() {
  const mailbox = new SimulatedMailbox(FOLDERS);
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

async function requests_of_a_run(options: SyncOptions): Promise<number> {
  const { chain } = await changed_since_first_backup();
  let count = 0;
  await chain.backup(options, () => void ++count);
  return count;
}

async function newest_removals(chain: SimulatedBackupChain): Promise<string[]> {
  return (await chain.manifests())[0]?.removed_object_ids ?? [];
}

describe('messages deleted before a full read (#1165)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 0, 1));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists exactly the messages of the mailbox after a forced full run', async () => {
    const { mailbox, chain } = await changed_since_first_backup();

    await chain.backup(FULL);

    const newest = await chain.newest();
    expect(newest.messages).toEqual(mailbox.contents());
    expect(newest.listed_count).toBe(newest.messages.length);
    // The moved message is listed by its new folder, so only the deleted one is recorded.
    expect(await newest_removals(chain)).toEqual(['deleted']);
  });

  it('records nothing for a full read that finds every message', async () => {
    const mailbox = new SimulatedMailbox(FOLDERS);
    mailbox.put('kept', 'inbox');
    const chain = new SimulatedBackupChain(mailbox);
    await chain.backup();
    mailbox.move('kept', 'archive');

    await chain.backup(FULL);

    expect(await newest_removals(chain)).toEqual([]);
    expect((await chain.newest()).messages).toEqual(['kept@archive']);
  });

  it('drops the messages of a folder that no longer exists', async () => {
    const { chain } = await changed_since_first_backup();
    const without_inbox = new SimulatedMailbox(['archive', 'other']);
    without_inbox.put('moved', 'archive');

    await chain.backup(FULL, undefined, without_inbox);

    expect((await chain.newest()).messages).toEqual(['moved@archive']);
  });

  it('records what an expired link of one folder hides, and nothing of the other folders', async () => {
    const { mailbox, chain } = await changed_since_first_backup();
    mailbox.expire_link('inbox');

    await chain.backup();

    expect((await chain.newest()).messages).toEqual(mailbox.contents());
    expect(await newest_removals(chain)).toEqual(['deleted']);
  });

  it('reads a folder in full again when the read an expired link forced did not finish', async () => {
    const { mailbox, chain } = await changed_since_first_backup();
    mailbox.put('failing', 'inbox');
    mailbox.expire_link('inbox');
    await chain.backup({}, (request) => {
      if (request === 'fetch_mime failing') throw graph_error(404);
    });
    const requests: string[] = [];

    await chain.backup({}, (request) => void requests.push(request));

    expect(requests).toContain('fetch_mime kept');
    expect((await chain.newest()).messages).toEqual(mailbox.contents());
  });

  it('records nothing in a filtered full run, and the deletion in the next complete one', async () => {
    const { mailbox, chain } = await changed_since_first_backup();

    await chain.backup({ ...FULL, folder_filter: ['inbox'] });
    expect(await newest_removals(chain)).toEqual([]);
    expect((await chain.newest()).messages).toContain('moved@inbox');

    await chain.backup();
    expect((await chain.newest()).messages).toEqual(mailbox.contents());
  });

  it('records the deletion once a later run finishes the folder a full run could not', async () => {
    const { mailbox, chain } = await changed_since_first_backup();

    await chain.backup(FULL, (request) => {
      if (request === 'fetch_mime new') throw graph_error(404);
    });
    expect(await newest_removals(chain)).toEqual([]);

    await chain.backup();
    expect((await chain.newest()).messages).toEqual(mailbox.contents());
    mailbox.put('later', 'inbox');
    await chain.backup();
    expect((await chain.newest()).messages).toEqual(mailbox.contents());
    expect(await newest_removals(chain)).toEqual([]);
  });

  describe.each([
    { run: 'an incremental run', options: {} },
    { run: 'a forced full run', options: FULL },
  ])('$run', ({ options }) => {
    it.each(FAULTS)('ends at the same snapshot after $name at every request', async ({ arm }) => {
      const requests = await requests_of_a_run(options);
      expect(requests).toBeGreaterThan(20);

      for (let at = 1; at <= requests; at++) {
        const { mailbox, chain } = await changed_since_first_backup();
        const fault = arm(at);

        await chain.backup({ ...options, ...fault.options }, fault.gate);
        mailbox.delete('old');
        await chain.backup();

        const newest = await chain.newest();
        expect(newest.messages, `after the fault at ${at}`).toEqual(mailbox.contents());
        expect(newest.listed_count).toBe(newest.messages.length);
        const removed = (await chain.manifests()).flatMap((m) => m.removed_object_ids ?? []);
        expect(removed).not.toContain('kept');
      }
    });
  });
});
