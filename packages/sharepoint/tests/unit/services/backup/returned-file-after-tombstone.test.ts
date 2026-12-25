import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError, type SharePointBackupResult } from '@wisecom/atlas-types';

import { harness } from './version-capture.fixtures';

/**
 * Issue #1162: a recorded deletion kept the file's path, name and eTag, so a file that returned
 * from the recycle bin unchanged read as "no change" and its tombstone stayed the newest state.
 */
const FILE = 'Report.docx';
const FILE_ID = `id-${FILE}`;

type Harness = ReturnType<typeof harness>;

/** The change types the run recorded for the file, in order. */
function changes_of(result: SharePointBackupResult): string[] {
  const entries = result.snapshot?.entries ?? [];
  return entries.filter((entry) => entry.file_id === FILE_ID).map((entry) => entry.change_type);
}

/** Runs a backup whose saved delta link Graph rejects, so it lists the whole library again. */
async function run_after_delta_reset(h: Harness): Promise<SharePointBackupResult> {
  vi.spyOn(h.connector, 'fetch_delta').mockImplementationOnce(async () => ({
    ...h.drive.delta(),
    reset_detected: true,
  }));
  return await h.run();
}

/** A library with two files backed up, one of which was then deleted. */
function harness_with_removed_file(): { h: Harness; setup: () => Promise<void> } {
  const h = harness();
  const setup = async (): Promise<void> => {
    h.drive.put_file('Other.docx');
    h.drive.put_file(FILE);
    await h.run();
    h.drive.remove_file(FILE);
  };
  return { h, setup };
}

describe('a SharePoint file that returns after a recorded deletion (issue #1162)', () => {
  it.each([
    { how: 'recovered with the same eTag', bring_back: 'recover_file' },
    { how: 'back with a new eTag', bring_back: 'put_file' },
  ] as const)('is recorded again when $how', async ({ bring_back }) => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    expect(changes_of(await h.run())).toEqual(['deleted']);

    h.drive[bring_back](FILE);
    const returned = await h.run();

    expect(changes_of(returned)).toEqual(['created']);
    expect(returned.snapshot?.entries[0]?.storage_key).toBeDefined();
  });

  it('is recorded again after a full read recorded the deletion', async () => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    expect(changes_of(await run_after_delta_reset(h))).toEqual(['deleted']);

    h.drive.recover_file(FILE);

    expect(changes_of(await h.run())).toEqual(['created']);
  });

  it('gets one tombstone when Graph reports the deletion again', async () => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    await h.run();
    h.drive.remove_file(FILE);

    const repeated = await h.run();

    expect(repeated.snapshot).toBeUndefined();
    expect(repeated.summary.deleted_items).toBe(0);
  });

  it('gets no second tombstone from delta after a full read recorded the deletion', async () => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    await run_after_delta_reset(h);
    h.drive.remove_file(FILE);

    expect((await h.run()).snapshot).toBeUndefined();
  });

  it('keeps its deletion for the next run when the library fails after reading it', async () => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    h.drive.put_file('Added.docx');
    // The deletion first, then a file whose version listing meets an outage.
    vi.spyOn(h.connector, 'fetch_delta').mockImplementationOnce(async (_drive, link) => {
      const delta = h.drive.delta(link);
      return { ...delta, items: delta.items.reverse() };
    });
    h.connector.list_file_versions.mockRejectedValueOnce(
      new GraphUnavailableError('Service Unavailable', { retries: 12, elapsed_ms: 1 }),
    );
    expect(changes_of(await h.run())).toEqual([]);

    expect(changes_of(await h.run())).toEqual(['deleted']);
  });

  it('gets a new tombstone when it is deleted again after it returned', async () => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    await h.run();
    h.drive.recover_file(FILE);
    await h.run();
    h.drive.remove_file(FILE);

    const [entry] = (await h.run()).snapshot?.entries ?? [];

    expect(entry).toMatchObject({ file_id: FILE_ID, change_type: 'deleted', file_name: FILE });
  });

  it('leaves the failed-items list when it is deleted again before it was stored', async () => {
    const { h, setup } = harness_with_removed_file();
    await setup();
    await h.run();
    h.drive.recover_file(FILE);
    vi.spyOn(h.connector, 'download_file_content').mockRejectedValue(new Error('broken download'));
    await h.run();
    expect(h.cursor()?.failed_items?.[FILE_ID]).toBeDefined();
    h.drive.remove_file(FILE);

    await h.run();

    expect(h.cursor()?.failed_items).toEqual({});
  });
});
