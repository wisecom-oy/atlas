import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OperationProgressEvent } from '@wisecom/atlas-types';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import {
  write_item_save_archive,
  type ItemSaveArchiveRun,
  type ItemSaveVisit,
} from '@/services/shared/save-archive/item-save-archive';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'atlas-item-save-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A run over three items that each write `<item>.txt`, then an `index.json` of the visit. */
function run_of(
  target: string | PassThrough,
  overrides: Partial<ItemSaveArchiveRun<string>> = {},
): { run: ItemSaveArchiveRun<string>; events: OperationProgressEvent[] } {
  const events: OperationProgressEvent[] = [];
  const run: ItemSaveArchiveRun<string> = {
    workload: 'contacts',
    target,
    output_path: typeof target === 'string' ? target : '',
    control: { on_progress: (event) => events.push(event) },
    items: ['a', 'b', 'c'],
    describe: (item) => item,
    export_item: (item, write) => write(`${item}.txt`, Buffer.from(item)),
    write_index: (write, visit: ItemSaveVisit) =>
      write('index.json', Buffer.from(JSON.stringify(visit))),
    ...overrides,
  };
  return { run, events };
}

describe('write_item_save_archive', () => {
  it('writes every item, then the index, and publishes the archive', async () => {
    const path = join(dir, 'out.zip');
    const { run, events } = run_of(path);

    const outcome = await write_item_save_archive(run);

    const entries = read_zip_entries(await readFile(path));
    expect([...entries.keys()]).toEqual(['a.txt', 'b.txt', 'c.txt', 'index.json']);
    expect(JSON.parse(entries.get('index.json')?.toString() ?? '')).toEqual({
      processed: 3,
      interrupted: false,
    });
    expect(outcome).toMatchObject({ processed: 3, interrupted: false });
    expect(outcome.total_bytes).toBeGreaterThan(0);
    expect(events.at(-1)).toMatchObject({ phase: 'completed', processed: 3, total: 3 });
  });

  it('publishes a path target that was interrupted, its index saying so', async () => {
    const path = join(dir, 'out.zip');
    let visited = 0;
    const { run, events } = run_of(path, {
      control: { should_interrupt: () => visited >= 1 },
      export_item: async (item, write) => {
        visited++;
        await write(`${item}.txt`, Buffer.from(item));
      },
    });
    void events;

    const outcome = await write_item_save_archive(run);

    const entries = read_zip_entries(await readFile(path));
    expect([...entries.keys()]).toEqual(['a.txt', 'index.json']);
    expect(JSON.parse(entries.get('index.json')?.toString() ?? '')).toEqual({
      processed: 1,
      interrupted: true,
    });
    expect(outcome).toMatchObject({ processed: 1, interrupted: true });
  });

  it('destroys an interrupted stream target, so a short archive is never a finished transfer', async () => {
    const sink = new PassThrough();
    sink.resume();
    let visited = 0;
    const { run, events } = run_of(sink, {
      control: {
        should_interrupt: () => visited >= 1,
        on_progress: (event) => events.push(event),
      },
      export_item: async (item, write) => {
        visited++;
        await write(`${item}.txt`, Buffer.from(item));
      },
    });

    const outcome = await write_item_save_archive(run);

    expect(outcome.interrupted).toBe(true);
    expect(sink.destroyed).toBe(true);
    expect(events.at(-1)).toMatchObject({ phase: 'interrupted', processed: 1 });
  });

  it('counts a stop requested after the last item as complete', async () => {
    const path = join(dir, 'out.zip');
    let visited = 0;
    const { run } = run_of(path, {
      control: { should_interrupt: () => visited >= 3 },
      export_item: async (item, write) => {
        visited++;
        await write(`${item}.txt`, Buffer.from(item));
      },
    });

    await expect(write_item_save_archive(run)).resolves.toMatchObject({ interrupted: false });
  });

  it('leaves nothing at the output path when an item throws', async () => {
    const path = join(dir, 'out.zip');
    const outage = new Error('storage unavailable');
    const { run, events } = run_of(path, {
      export_item: async (item, write) => {
        if (item === 'b') throw outage;
        await write(`${item}.txt`, Buffer.from(item));
      },
    });

    await expect(write_item_save_archive(run)).rejects.toBe(outage);
    expect(existsSync(path)).toBe(false);
    expect(events.at(-1)).toMatchObject({ phase: 'interrupted' });
  });
});
