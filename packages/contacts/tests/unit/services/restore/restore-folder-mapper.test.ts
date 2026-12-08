import { describe, expect, it } from 'vitest';
import type { ContactFolderRecord, ContactManifestEntry } from '@wisecom/atlas-types';
import { folder } from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { contacts_target } from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';

import { folders_holding, map_source_folders } from '@/services/restore/restore-folder-mapper';

const TARGET = { tenant_id: 'tenant-1', mailbox_id: 'mailbox-1' };

const SOURCE: ContactFolderRecord[] = [
  { folder_id: 'src-default', display_name: 'Contacts', path: [] },
  { folder_id: 'src-team', display_name: 'Team', path: ['Team'] },
  { folder_id: 'src-sub', display_name: 'Sub', path: ['Team', 'Sub'] },
];

describe('map_source_folders', () => {
  it('maps a source folder onto a target folder whose name differs only in case', async () => {
    const target = contacts_target();
    target.connector.list_contact_folders = async () => [
      folder('f-default', 'Contacts'),
      folder('f-team', 'team', ['team']),
      folder('f-sub', 'SUB', ['team', 'SUB']),
    ];

    const mapping = await map_source_folders(target.connector, TARGET, SOURCE);

    expect(target.created_folders).toEqual([]);
    expect(mapping.errors).toEqual([]);
    expect([...mapping.target_by_source]).toEqual([
      ['src-default', 'f-default'],
      ['src-team', 'f-team'],
      ['src-sub', 'f-sub'],
    ]);
  });

  it('creates missing folders parent first and maps each source folder to its own target', async () => {
    const target = contacts_target();

    const mapping = await map_source_folders(target.connector, TARGET, SOURCE);

    expect(target.created_folders).toEqual([
      { parent: 'f-default', name: 'Team' },
      { parent: 'f-new-1', name: 'Sub' },
    ]);
    expect(mapping.folders_created).toBe(2);
    expect(mapping.target_by_source.get('src-sub')).toBe('f-new-2');
  });
});

/** A manifest entry in `folder_id`; only the folder matters to `folders_holding`. */
function entry_in(folder_id: string): ContactManifestEntry {
  return {
    contact_id: `c-${folder_id}`,
    folder_id,
    storage_key: 'k',
    checksum: 'x',
    size_bytes: 1,
  };
}

describe('folders_holding', () => {
  const FOLDERS: ContactFolderRecord[] = [
    ...SOURCE,
    { folder_id: 'src-teams', display_name: 'Teams', path: ['Teams'] },
    { folder_id: 'src-other', display_name: 'Other', path: ['Other'] },
  ];

  it('keeps the folders holding an entry and every folder above them, in snapshot order', () => {
    const held = folders_holding(FOLDERS, [entry_in('src-sub')]);

    expect(held.map((f) => f.folder_id)).toEqual(['src-default', 'src-team', 'src-sub']);
  });

  it('leaves out a sibling whose name only starts with a parent name', () => {
    const held = folders_holding(FOLDERS, [entry_in('src-team')]);

    expect(held.map((f) => f.folder_id)).toEqual(['src-default', 'src-team']);
  });

  it('keeps only the default folder for an entry in it', () => {
    expect(folders_holding(FOLDERS, [entry_in('src-default')]).map((f) => f.folder_id)).toEqual([
      'src-default',
    ]);
  });
});
