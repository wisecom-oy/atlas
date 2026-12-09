import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { MAILBOX, OWNER, STORED_ITEM_WORKLOADS, TENANT, run_command } from './stored-item-fixtures';

/**
 * Issue #1054: the ID `list -s` prints for an entry is passed unchanged to the restore use case by
 * `restore --event` or `restore --contact`. The restore services match it against the same manifest
 * field, which `listed-ids-restore.test.ts` in the workload packages pins.
 */

let stdout: CapturedStdout;
let console_lines: string[];

beforeEach(() => {
  console_lines = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    console_lines.push(args.join(' '));
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  stdout = capture_stdout({ columns: 80 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe.each(STORED_ITEM_WORKLOADS)('atlas $name list -s, then restore', (workload) => {
  it('restores exactly the entry whose printed ID is passed back', async () => {
    const manifest = workload.manifest(3);
    const catalog = { [workload.snapshot_method]: vi.fn().mockResolvedValue(manifest) };
    await run_command(workload, { catalog }, [
      'list',
      '-m',
      MAILBOX,
      '-s',
      workload.snapshot,
      workload.reveal_flag,
    ]);
    // The ID is the line above the entry's columns, read from the output rather than the fixture.
    const columns_line = console_lines.findIndex((line) => line.includes(workload.label(1)));
    const printed_id = console_lines[columns_line - 1]!;

    const restore = vi.fn().mockResolvedValue({ errors: [], interrupted: false });
    await run_command(workload, { restore: { [workload.restore_method]: restore } }, [
      'restore',
      '-m',
      MAILBOX,
      '-s',
      workload.snapshot,
      workload.item_flag,
      printed_id,
    ]);

    const entry = manifest.entries[1]!;
    const stored_id = 'event_id' in entry ? entry.event_id : entry.contact_id;
    expect(printed_id).toBe(stored_id);
    expect(restore).toHaveBeenCalledWith(
      TENANT,
      OWNER,
      expect.objectContaining({
        snapshot_id: workload.snapshot,
        [workload.restore_option]: [stored_id],
      }),
    );
  });
});
