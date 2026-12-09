import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError, UnreadableObjectsError } from '@wisecom/atlas-types';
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

/** Issue #1054: `read -m -s --event|--contact` prints one stored item, `--json` the record. */

let stdout: CapturedStdout;
let log_lines: string[];
let error_lines: string[];

beforeEach(() => {
  log_lines = [];
  error_lines = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    log_lines.push(args.join(' '));
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    error_lines.push(args.join(' '));
  });
  stdout = capture_stdout({ columns: 200 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function catalog_reading(workload: StoredItemWorkload, read: ReturnType<typeof vi.fn>) {
  return { [workload.read_method]: read } satisfies PortMethods;
}

function read_item(workload: StoredItemWorkload, catalog: PortMethods, ...extra: string[]) {
  return run_command(workload, { catalog }, [
    'read',
    '-m',
    MAILBOX,
    '-s',
    workload.snapshot,
    workload.item_flag,
    workload.read_id,
    ...extra,
  ]);
}

describe.each(STORED_ITEM_WORKLOADS)('atlas $name read', (workload) => {
  it('reads the item through the catalog use case with the resolved mailbox', async () => {
    const read = vi.fn().mockResolvedValue(workload.stored);

    await read_item(workload, catalog_reading(workload, read));

    expect(read).toHaveBeenCalledWith(TENANT, OWNER, workload.snapshot, workload.read_id);
  });

  it(`requires ${workload.item_flag} and -s`, async () => {
    const read = vi.fn();
    const catalog = catalog_reading(workload, read);

    const without_item = run_command(workload, { catalog }, ['read', '-m', MAILBOX, '-s', 'x']);
    await expect(without_item).rejects.toThrow(workload.item_flag);
    const without_snapshot = run_command(workload, { catalog }, [
      'read',
      '-m',
      MAILBOX,
      workload.item_flag,
      'x',
    ]);
    await expect(without_snapshot).rejects.toThrow('--snapshot');
    expect(read).not.toHaveBeenCalled();
  });

  it('prints the stored item in readable form', async () => {
    const read = vi.fn().mockResolvedValue(workload.stored);

    await read_item(workload, catalog_reading(workload, read));

    const text = stdout.text();
    for (const expected of workload.read_view) expect(text).toContain(expected);
  });

  it('prints only the stored record as JSON with --json, logging the lookup to stderr', async () => {
    const read = vi.fn().mockResolvedValue(workload.stored);

    await read_item(workload, catalog_reading(workload, read), '--json');

    expect(log_lines).toHaveLength(1);
    expect(JSON.parse(log_lines[0]!)).toEqual(workload.stored);
    expect(stdout.text()).toBe('');
    expect(error_lines.join('\n')).toContain(`Resolved ${MAILBOX}`);
  });

  it('rejects a missing item with the NotFoundError of the use case and prints nothing', async () => {
    const missing = new NotFoundError(`${workload.read_id} not found in snapshot`);
    const read = vi.fn().mockRejectedValue(missing);

    await expect(read_item(workload, catalog_reading(workload, read), '--json')).rejects.toBe(
      missing,
    );
    expect(log_lines).toEqual([]);
  });

  it('rejects a damaged item with UnreadableObjectsError naming its key', async () => {
    const damaged = new UnreadableObjectsError('Stored item is damaged', ['calendar/data/damaged']);
    const read = vi.fn().mockRejectedValue(damaged);

    await expect(read_item(workload, catalog_reading(workload, read))).rejects.toBe(damaged);
  });
});

describe('calendar read view', () => {
  it('lists attachment name, type, and size, and summarises a series', async () => {
    const calendar = STORED_ITEM_WORKLOADS[0];
    const series = {
      ...calendar.stored,
      event_type: 'seriesMaster',
      event: {
        ...calendar.stored.event,
        recurrence: {
          pattern: { type: 'weekly', interval: 2 },
          range: { type: 'endDate', startDate: '2026-01-05', endDate: '2026-06-29' },
        },
        exceptionOccurrences: [{ id: 'x-1' }],
        cancelledOccurrences: ['c-1', 'c-2'],
      },
    };

    await read_item(calendar, catalog_reading(calendar, vi.fn().mockResolvedValue(series)));

    const text = stdout.text();
    expect(text).toMatch(/Type:\s+series\n/);
    expect(text).toMatch(/agenda\.pdf\s+application\/pdf\s+2(\.0)? KB/);
    expect(text).toContain(
      'weekly, interval 2, 2026-01-05 to 2026-06-29, 1 changed occurrence(s), 2 cancelled occurrence(s)',
    );
  });
});

describe('contacts read view', () => {
  it('says whether a photo is stored, without writing the photo', async () => {
    const contacts = STORED_ITEM_WORKLOADS[1];
    const read = vi.fn().mockResolvedValue({ ...contacts.stored, has_photo: false });
    const catalog = { ...catalog_reading(contacts, read), read_contact_photo: vi.fn() };

    await read_item(contacts, catalog);

    expect(stdout.text()).toMatch(/Photo:\s+none/);
    expect(catalog.read_contact_photo).not.toHaveBeenCalled();
  });
});
