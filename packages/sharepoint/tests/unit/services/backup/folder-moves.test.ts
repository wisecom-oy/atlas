import { describe, expect, it } from 'vitest';
import type { SharePointDeltaCursor } from '@wisecom/atlas-types';
import { stub_folder_tree_drive } from '@wisecom/atlas-types/testing/drive/stub-folder-tree-drive';
import { folder_move_harness } from './folder-moves.fixtures';

/**
 * Issue #1160 for SharePoint: Graph's delta returns a renamed or moved folder without the files
 * below it, so those files kept their old path in every later snapshot.
 */

/** One backup of `/Projects/a.docx` and `/Projects/Sub/c.pptx`. */
async function backed_up_projects() {
  const h = folder_move_harness();
  const projects = h.drive.add_folder('Projects');
  const sub = h.drive.add_folder('Sub', projects);
  const a = h.drive.add_file('a.docx', projects);
  h.drive.add_file('c.pptx', sub);
  await h.run();
  return { h, projects, a };
}

const RENAMED = ['/Projects 2026/Sub/c.pptx', '/Projects 2026/a.docx'];

describe('SharePoint backup after a folder change (#1160)', () => {
  it('re-paths every file below a renamed folder, keeping its content and library', async () => {
    const { h, projects, a } = await backed_up_projects();
    const before = h.folded().find((entry) => entry.file_id === a)!;
    h.drive.rename(projects, 'Projects 2026');

    const result = await h.run();

    expect(h.live_paths()).toEqual(RENAMED);
    expect(h.downloaded()).toEqual([]);
    expect(result.snapshot!.entries.find((entry) => entry.file_id === a)).toMatchObject({
      change_type: 'moved',
      storage_key: before.storage_key,
      library_name: 'Library drive-1',
    });
  });

  it('follows a move and two renames between runs', async () => {
    const { h, projects } = await backed_up_projects();
    const archive = h.drive.add_folder('Archive');
    h.drive.move(projects, archive);
    h.drive.rename(projects, 'Interim');
    h.drive.rename(projects, 'Done');

    await h.run();

    expect(h.live_paths()).toEqual(['/Archive/Done/Sub/c.pptx', '/Archive/Done/a.docx']);
  });

  it('keeps apart a new folder with the old name, an edited file and a deleted one', async () => {
    const { h, projects, a } = await backed_up_projects();
    const gone = h.drive.add_file('gone.txt', projects);
    await h.run();
    h.drive.rename(projects, 'Old');
    h.drive.edit_file(a);
    h.drive.remove(gone);
    const again = h.drive.add_folder('Projects');
    const added = h.drive.add_file('a.docx', again);

    const result = await h.run();

    expect(h.live_paths()).toEqual(['/Old/Sub/c.pptx', '/Old/a.docx', '/Projects/a.docx']);
    expect(h.downloaded().sort()).toEqual([a, added].sort());
    expect(result.snapshot!.entries.filter((entry) => entry.file_id === a)).toHaveLength(1);
  });

  it('never touches another library that has a folder at the same path', async () => {
    const libraries = [stub_folder_tree_drive('lib1'), stub_folder_tree_drive('lib2')];
    const h = folder_move_harness(libraries);
    const folders = libraries.map((library) => {
      const folder = library.add_folder('Projects');
      library.add_file(`${library.drive_id}.txt`, folder);
      return folder;
    });
    await h.run();
    libraries[1]!.rename(folders[1]!, 'Renamed');

    await h.run();

    expect(h.live_paths()).toEqual(['/Projects/lib1.txt', '/Renamed/lib2.txt']);
  });

  it('resumes every library of a run, although their root folders share one item id', async () => {
    const libraries = [stub_folder_tree_drive('d1'), stub_folder_tree_drive('d2')];
    const h = folder_move_harness(libraries);
    for (const library of libraries) library.add_file('a.docx', library.add_folder('Projects'));
    await h.run();

    await h.run();

    for (const library of libraries) {
      expect(library.requested_links).toEqual([undefined, expect.stringMatching(/^link:/)]);
    }
  });

  it('lists a library in full once for a cursor without the folder index', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    // What an Atlas without the index saves after a run that saw the rename and ignored it.
    const { folder_by_item_id: _index, ...cursor } = h.stores.saved_cursors.at(-1)!;
    h.stores.saved_cursors.push({
      ...(cursor as SharePointDeltaCursor),
      delta_link_by_drive: { [h.drive.drive_id]: h.drive.delta().delta_link },
    });

    const upgraded = await h.run();

    expect(h.drive.requested_links.at(-1)).toBeUndefined();
    expect(h.live_paths()).toEqual(RENAMED);
    expect(h.downloaded()).toEqual([]);
    expect(upgraded.snapshot!.entries[0]).toMatchObject({ library_name: 'Library drive-1' });
    await h.run();
    expect(h.drive.requested_links.at(-1)).toBeDefined();
  });

  it('relocates on the next run when the library was interrupted', async () => {
    const { h, projects } = await backed_up_projects();
    h.drive.rename(projects, 'Projects 2026');
    h.drive.add_file('new.docx', projects);
    await h.run({ should_interrupt: () => h.downloaded().length > 0 });
    expect(h.live_paths()).not.toContain(RENAMED[0]);

    await h.run();

    expect(h.live_paths()).toEqual([...RENAMED, '/Projects 2026/new.docx']);
  });
});
