import { describe, expect, it } from 'vitest';
import type { MailFolder, ManifestEntry } from '@wisecom/atlas-types';
import {
  folders_without_saved_link,
  removal_runs_by_folder,
} from '@/services/backup/snapshot-manifest-builder';

function folder(folder_id: string): MailFolder {
  return { folder_id, display_name: folder_id, folder_path: folder_id, total_item_count: 0 };
}

function entry(object_id: string, folder_id?: string): ManifestEntry {
  return {
    object_id,
    storage_key: object_id,
    checksum: object_id,
    size_bytes: 1,
    ...(folder_id && { folder_id }),
  };
}

describe('what a manifest records about the folders of a run (#1156)', () => {
  it('names the folder of each stretch of removals, in the order the folders were read', () => {
    expect(removal_runs_by_folder([folder('b'), folder('a'), folder('c')], { a: 2, b: 1 })).toEqual(
      [
        { count: 1, folder_id: 'b' },
        { count: 2, folder_id: 'a' },
      ],
    );
  });

  it('names each folder that has entries and no saved link once', () => {
    const entries = [entry('1', 'a'), entry('2', 'b'), entry('3', 'b'), entry('4')];

    expect(folders_without_saved_link(entries, { a: 'link' })).toEqual(['b']);
    expect(folders_without_saved_link(entries, { a: 'link', b: 'link' })).toEqual([]);
  });
});
