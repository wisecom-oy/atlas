import { describe, expect, it } from 'vitest';
import { stub_folder_tree_drive } from '@wisecom/atlas-types/testing/drive/stub-folder-tree-drive';
import { folder_move_harness } from './folder-moves.fixtures';

/**
 * Issue #1160: Graph's delta returns a renamed or moved folder without the files below it, so
 * those files kept their old path in every later snapshot.
 */

/** One backup of `/Projects/a.docx`, `/Projects/b.xlsx` and `/Projects/Sub/c.pptx`. */
async function backed_up_projects() {
  const h = folder_move_harness();
  const projects = h.drive.add_folder('Projects');
  const sub = h.drive.add_folder('Sub', projects);
  const a = h.drive.add_file('a.docx', projects);
  const b = h.drive.add_file('b.xlsx', projects);
  const c = h.drive.add_file('c.pptx', sub);
  await h.run();
  return { h, projects, sub, a, b, c };
}

describe('OneDrive backup after a folder change (#1160)', () => {
  it('re-paths every file below a renamed folder without downloading them', async () => {
    const { h, projects, a } = await backed_up_projects();
    const before = h.folded().find((entry) => entry.file_id === a)!;
    h.drive.rename(projects, 'Projects 2026');
    const added = h.drive.add_file('new.docx', projects);

    const result = await h.run();

    expect(h.live_paths()).toEqual([
      '/Projects 2026/Sub/c.pptx',
      '/Projects 2026/a.docx',
      '/Projects 2026/b.xlsx',
      '/Projects 2026/new.docx',
    ]);
    expect(h.downloaded()).toEqual([added]);
    const moved = result.snapshot!.entries.find((entry) => entry.file_id === a)!;
    expect(moved).toMatchObject({
      change_type: 'moved',
      storage_key: before.storage_key,
      checksum: before.checksum,
      size_bytes: before.size_bytes,
    });
    expect(moved).not.toHaveProperty('web_url');
    expect(result.summary.healthy).toBe(true);
  });

  it('re-paths the files of a moved folder', async () => {
    const { h, projects } = await backed_up_projects();
    const archive = h.drive.add_folder('Archive');
    h.drive.move(projects, archive);

    await h.run();

    expect(h.live_paths()).toEqual([
      '/Archive/Projects/Sub/c.pptx',
      '/Archive/Projects/a.docx',
      '/Archive/Projects/b.xlsx',
    ]);
    expect(h.downloaded()).toEqual([]);
  });

  it('re-paths the files two levels below a renamed parent', async () => {
    const { h, projects, sub } = await backed_up_projects();
    h.drive.rename(projects, 'P');
    await h.run();
    h.drive.rename(sub, 'S');
    h.drive.rename(projects, 'Q');

    await h.run();

    expect(h.live_paths()).toEqual(['/Q/S/c.pptx', '/Q/a.docx', '/Q/b.xlsx']);
  });

  it('follows two renames between runs to the last name', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Interim');
    h.drive.rename(projects, 'Final');

    await h.run();

    expect(h.live_paths()).toEqual(['/Final/Sub/c.pptx', '/Final/a.docx', '/Final/b.xlsx']);
  });

  it('keeps a new folder with the old name apart from the renamed one', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Old');
    const again = h.drive.add_folder('Projects');
    h.drive.add_file('a.docx', again);
    await h.run();
    const expected = ['/Old/Sub/c.pptx', '/Old/a.docx', '/Old/b.xlsx', '/Projects/a.docx'];
    expect(h.live_paths()).toEqual(expected);

    // The next rename of either folder touches only its own files.
    h.drive.rename(again, 'New');
    await h.run();
    expect(h.live_paths()).toEqual(['/New/a.docx', ...expected.slice(0, 3)]);
  });

  it('swaps two folder names without mixing their files', async () => {
    const h = folder_move_harness();
    const one = h.drive.add_folder('One');
    const two = h.drive.add_folder('Two');
    h.drive.add_file('1.txt', one);
    h.drive.add_file('2.txt', two);
    await h.run();
    h.drive.rename(one, 'Tmp');
    h.drive.rename(two, 'One');
    h.drive.rename(one, 'Two');

    await h.run();

    expect(h.live_paths()).toEqual(['/One/2.txt', '/Two/1.txt']);
  });

  it('downloads a file edited in the same window and records it once, at the new path', async () => {
    const { h, projects, a } = await backed_up_projects();
    h.drive.edit_file(a);
    h.drive.rename(projects, 'Projects 2026');

    const result = await h.run();

    expect(h.downloaded()).toEqual([a]);
    const entries = result.snapshot!.entries.filter((entry) => entry.file_id === a);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ parent_path: '/Projects 2026', change_type: 'moved' });
  });

  it('leaves a file deleted in the same window, or in an earlier one, deleted', async () => {
    const { h, projects, a, b } = await backed_up_projects();
    h.drive.remove(a);
    await h.run();
    h.drive.remove(b);
    h.drive.rename(projects, 'Projects 2026');

    await h.run();

    expect(h.live_paths()).toEqual(['/Projects 2026/Sub/c.pptx']);
  });

  it('never touches another drive that has a folder at the same path', async () => {
    const drives = [stub_folder_tree_drive('d1'), stub_folder_tree_drive('d2')];
    const h = folder_move_harness(drives);
    const [first, second] = drives.map((drive) => {
      const folder = drive.add_folder('Projects');
      drive.add_file(`${drive.drive_id}.txt`, folder);
      return folder;
    });
    await h.run();
    drives[0]!.rename(first!, 'Renamed');
    expect(second).toBeDefined();

    await h.run();

    expect(h.live_paths()).toEqual(['/Projects/d2.txt', '/Renamed/d1.txt']);
  });

  it('resumes every drive of a run, although their root folders share one item id', async () => {
    const drives = [stub_folder_tree_drive('d1'), stub_folder_tree_drive('d2')];
    const h = folder_move_harness(drives);
    for (const drive of drives) drive.add_file('a.docx', drive.add_folder('Projects'));
    await h.run();

    await h.run();

    for (const drive of drives) {
      expect(drive.requested_links).toEqual([undefined, expect.stringMatching(/^link:/)]);
    }
  });

  it('writes nothing on the run after the rename was recorded', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    await h.run();

    const idle = await h.run();

    expect(idle.snapshot).toBeUndefined();
    expect(idle.summary.no_snapshot_reason).toBe('no_changes');
  });
});
