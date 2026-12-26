import { describe, expect, it, vi } from 'vitest';
import type { OneDriveDeltaCursor } from '@wisecom/atlas-types';
import { folder_move_harness } from './folder-moves.fixtures';

/**
 * Issue #1160, the ways a run can miss or repeat a folder change: a cursor from an earlier Atlas,
 * a run that stops part way, and snapshots that cannot be read.
 */

type Harness = ReturnType<typeof folder_move_harness>;

const RENAMED = ['/Projects 2026/a.docx', '/Projects 2026/b.xlsx'];

/** One backup of `/Projects/a.docx` and `/Projects/b.xlsx`. */
async function backed_up_projects() {
  const h = folder_move_harness();
  const projects = h.drive.add_folder('Projects');
  const a = h.drive.add_file('a.docx', projects);
  const b = h.drive.add_file('b.xlsx', projects);
  await h.run();
  return { h, projects, a, b };
}

/** What an Atlas without the folder index saves after a run that saw a rename and ignored it. */
function save_cursor_without_index(h: Harness): void {
  const { folder_by_item_id: _index, ...cursor } = h.stores.saved_cursors.at(-1)!;
  h.stores.saved_cursors.push({
    ...(cursor as OneDriveDeltaCursor),
    delta_link_by_drive: { [h.drive.drive_id]: h.drive.delta().delta_link },
  });
}

describe('a cursor saved by an Atlas without the folder index', () => {
  it('lists the drive in full once and repairs stale paths without a download', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    save_cursor_without_index(h);

    const upgraded = await h.run();

    expect(h.drive.requested_links.at(-1)).toBeUndefined();
    expect(h.live_paths()).toEqual(RENAMED);
    expect(h.downloaded()).toEqual([]);
    expect(upgraded.summary).toMatchObject({ healthy: true, deleted_items: 0 });

    await h.run();
    expect(h.drive.requested_links.at(-1)).toBeDefined();
  });

  it('downloads a stale file whose content changed as well', async () => {
    const { h, projects, a } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    save_cursor_without_index(h);
    h.drive.edit_file(a);

    await h.run();

    expect(h.live_paths()).toEqual(RENAMED);
    expect(h.downloaded()).toEqual([a]);
  });

  it('keeps listing in full until a listing finishes', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    save_cursor_without_index(h);
    let polls = 0;
    // Stops at the second item of the drive, after the scan itself began.
    await h.run({ should_interrupt: () => ++polls > 3 });
    await h.run();

    expect(h.drive.requested_links.slice(-2)).toEqual([undefined, undefined]);
    expect(h.live_paths()).toEqual(RENAMED);
  });
});

describe('a run that did not finish', () => {
  it('relocates again when the snapshot was written and the cursor was not', async () => {
    const h = folder_move_harness();
    const one = h.drive.add_folder('One');
    const two = h.drive.add_folder('Two');
    h.drive.add_file('1.txt', one);
    h.drive.add_file('2.txt', two);
    await h.run();
    h.drive.rename(two, 'Three');
    h.drive.rename(one, 'Two');
    await h.run();
    h.stores.saved_cursors.pop();

    await h.run();

    // Read from the snapshot, `1.txt` is already in `/Two` and would follow the other rename.
    expect(h.live_paths()).toEqual(['/Three/2.txt', '/Two/1.txt']);
  });

  it('relocates on the next run when the drive was interrupted', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    h.drive.add_file('new.docx', projects);
    h.drive.add_file('newer.docx', projects);
    await h.run({ should_interrupt: () => h.downloaded().length > 0 });
    expect(h.live_paths()).not.toContain(RENAMED[0]);

    await h.run();

    expect(h.live_paths()).toEqual([
      ...RENAMED,
      '/Projects 2026/new.docx',
      '/Projects 2026/newer.docx',
    ]);
  });

  it('relocates on the next run when the drive failed', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    h.drive.add_file('new.docx', projects);
    vi.spyOn(h.stores.ctx.storage, 'put').mockRejectedValueOnce(
      Object.assign(new Error('SlowDown'), { $metadata: { httpStatusCode: 503 } }),
    );
    const failed = await h.run();
    expect(failed.summary.errors).toHaveLength(1);

    await h.run();

    expect(h.live_paths()).toEqual([...RENAMED, '/Projects 2026/new.docx']);
  });
});

describe('content that cannot be reused or fetched', () => {
  it('lists the drive in full and downloads again when the earlier snapshots are unreadable', async () => {
    const { h, projects, a, b } = await backed_up_projects();
    h.unreadable_keys.push('onedrive/manifests/owner/od-snap-1-abc.json');
    h.drive.rename(projects, 'Projects 2026');
    await h.run();

    await h.run();

    expect(h.drive.requested_links.at(-1)).toBeUndefined();
    expect(h.downloaded().sort()).toEqual([a, b]);
    expect(h.live_paths()).toEqual(RENAMED);
  });

  it('moves the earlier content along when an edited file could not be stored', async () => {
    const { h, projects, a } = await backed_up_projects();
    h.drive.edit_file(a);
    h.drive.rename(projects, 'Projects 2026');
    h.download_file_content.mockResolvedValueOnce(undefined as never);

    const partial = await h.run();

    expect(partial.summary.healthy).toBe(false);
    expect(h.live_paths()).toEqual(RENAMED);

    const retried = await h.run();
    expect(h.downloaded()).toEqual([a]);
    expect(retried.summary.healthy).toBe(true);
  });
});

describe('a run with a folder scope', () => {
  it('re-paths the files of a folder renamed inside the scope', async () => {
    const h = folder_move_harness();
    const work = h.drive.add_folder('Work');
    const team = h.drive.add_folder('Team', work);
    h.drive.add_file('plan.docx', team);
    await h.run({ folder_scope: '/Work' });
    h.drive.rename(team, 'Crew');

    await h.run({ folder_scope: '/Work' });

    expect(h.live_paths()).toEqual(['/Work/Crew/plan.docx']);
  });
});
