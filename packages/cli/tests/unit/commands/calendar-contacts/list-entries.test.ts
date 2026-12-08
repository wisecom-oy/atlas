import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '@wisecom/atlas-types';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import {
  MAILBOX,
  OWNER,
  STORED_ITEM_WORKLOADS,
  TENANT,
  run_command,
  type PortMethods,
  type StoredItemWorkload,
} from './stored-item-fixtures';

/** Issue #1054: `list -m -s` lists a snapshot's entries with the IDs restore and read take. */

let stdout: CapturedStdout;
let console_lines: string[];

beforeEach(() => {
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  // An 80-column terminal: the width at which a table would cut every Graph item ID.
  stdout = capture_stdout({ columns: 80 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function catalog_with(workload: StoredItemWorkload, count: number): PortMethods {
  return {
    [workload.snapshot_method]: vi.fn().mockResolvedValue(workload.manifest(count)),
    [workload.summaries_method]: vi.fn().mockResolvedValue([]),
  };
}

function list_entries(workload: StoredItemWorkload, catalog: PortMethods, ...extra: string[]) {
  return run_command(workload, { catalog }, [
    'list',
    '-m',
    MAILBOX,
    '-s',
    workload.snapshot,
    ...extra,
  ]);
}

describe.each(STORED_ITEM_WORKLOADS)('atlas $name list -s', (workload) => {
  it('reads that one snapshot of the resolved mailbox, not the summary index', async () => {
    const catalog = catalog_with(workload, 2);

    await list_entries(workload, catalog);

    expect(catalog[workload.snapshot_method]).toHaveBeenCalledWith(
      TENANT,
      OWNER,
      workload.snapshot,
    );
    expect(catalog[workload.summaries_method]).not.toHaveBeenCalled();
  });

  it('prints every entry ID whole on its own line, even at 80 columns', async () => {
    const manifest = workload.manifest(3);
    const catalog = catalog_with(workload, 3);

    await list_entries(workload, catalog);

    const ids = manifest.entries.map((entry) =>
      'event_id' in entry ? entry.event_id : entry.contact_id,
    );
    for (const id of ids) {
      expect(id.length).toBeGreaterThan(80);
      expect(console_lines).toContain(id);
    }
  });

  it(`hides item and ${workload.name === 'calendar' ? 'calendar' : 'folder'} names unless ${workload.reveal_flag} is given`, async () => {
    await list_entries(workload, catalog_with(workload, 1));
    const hidden = console_lines.join('\n');
    expect(hidden).not.toContain(workload.label(0));
    expect(hidden).not.toContain(workload.container_label);
    expect(hidden).toContain('HIDDEN');

    console_lines.length = 0;
    await list_entries(workload, catalog_with(workload, 1), workload.reveal_flag);
    const revealed = console_lines.join('\n');
    expect(revealed).toContain(workload.label(0));
    expect(revealed).toContain(workload.container_label);
  });

  it('caps the listing at 50 entries, and --all lifts the cap', async () => {
    const manifest = workload.manifest(60);
    const last = manifest.entries[59]!;
    const last_id = 'event_id' in last ? last.event_id : last.contact_id;

    await list_entries(workload, catalog_with(workload, 60));
    expect(console_lines).not.toContain(last_id);
    expect(console_lines.join('\n')).toContain('50 of 60 shown, use --all');

    console_lines.length = 0;
    await list_entries(workload, catalog_with(workload, 60), '--all');
    expect(console_lines).toContain(last_id);
  });

  it('says so when the snapshot holds no entries', async () => {
    await list_entries(workload, catalog_with(workload, 0));

    expect(console_lines.join('\n')).toMatch(/No (events|contacts) in this snapshot\./);
  });

  it('rejects a snapshot the mailbox does not have with the NotFoundError of the use case', async () => {
    const missing = new NotFoundError(`snapshot ${workload.snapshot} not found for mailbox`);
    const catalog = { [workload.snapshot_method]: vi.fn().mockRejectedValue(missing) };

    await expect(list_entries(workload, catalog)).rejects.toBe(missing);
  });

  it('keeps listing snapshots when -s is not given', async () => {
    const catalog = catalog_with(workload, 1);

    await run_command(workload, { catalog }, ['list', '-m', MAILBOX]);

    expect(catalog[workload.summaries_method]).toHaveBeenCalledWith(TENANT, OWNER);
    expect(catalog[workload.snapshot_method]).not.toHaveBeenCalled();
  });
});

describe('calendar entry columns', () => {
  it('shows the start in UTC, the calendar name, and whether the event is a series', async () => {
    const calendar = STORED_ITEM_WORKLOADS[0];

    await list_entries(calendar, catalog_with(calendar, 2), '-S');

    const text = console_lines.join('\n');
    expect(text).toMatch(/2026-12-10 08:00 UTC\s+Board meetings\s+series\s+Planning 0/);
    expect(text).toMatch(/2026-12-10 08:00 UTC\s+Board meetings\s+single\s+Planning 1/);
  });

  it('keeps the start and type, and drops the calendar column, while labels are hidden', async () => {
    const calendar = STORED_ITEM_WORKLOADS[0];

    await list_entries(calendar, catalog_with(calendar, 1));

    expect(console_lines).toContain('  2026-12-10 08:00 UTC  series  HIDDEN');
  });
});

describe('contacts entry columns', () => {
  it('shows the folder path, the default folder as Contacts, and a stored photo', async () => {
    const contacts = STORED_ITEM_WORKLOADS[1];

    await list_entries(contacts, catalog_with(contacts, 2), '-N');

    const text = console_lines.join('\n');
    expect(text).toMatch(/Team\s+Contact 0\s+photo/);
    expect(text).toMatch(/Contacts\s+Contact 1$/m);
  });

  it('keeps the photo marker, and drops the folder column, while labels are hidden', async () => {
    const contacts = STORED_ITEM_WORKLOADS[1];

    await list_entries(contacts, catalog_with(contacts, 2));

    expect(console_lines).toContain('  HIDDEN  photo');
    expect(console_lines).toContain('  HIDDEN');
  });
});
