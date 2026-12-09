import { describe, expect, it } from 'vitest';
import type { ContactManifestEntry, ContactsSnapshotManifest } from '@wisecom/atlas-types';
import type { FullSnapshotStatsInput } from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import {
  CONTACTS_MAILBOX,
  contacts_snapshot,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { aggregate_contacts_stats } from '@/services/stats/stats-aggregator';

function contact(contact_id: string, folder_id: string, size: number, photo?: number) {
  const entry: ContactManifestEntry = {
    contact_id,
    folder_id,
    storage_key: `contacts/data/${CONTACTS_MAILBOX}/${contact_id}`,
    checksum: contact_id,
    size_bytes: size,
  };
  if (photo === undefined) return entry;
  return {
    ...entry,
    photo_storage_key: `contacts/photos/${CONTACTS_MAILBOX}/${contact_id}`,
    photo_checksum: `${contact_id}-photo`,
    photo_size_bytes: photo,
  };
}

function input(
  newest: ContactsSnapshotManifest | undefined,
): FullSnapshotStatsInput<ContactsSnapshotManifest> {
  return {
    history: {
      owner_id: CONTACTS_MAILBOX,
      snapshot_count: 1,
      first_backup_at: '2025-01-01T00:00:00.000Z',
      latest_backup_at: '2025-01-01T00:00:00.000Z',
      latest_snapshot_id: 'ct-snap-1-abc',
    },
    months: [{ month: '2025-01', snapshot_count: 1, item_count: 3, size_bytes: 400 }],
    newest,
  };
}

describe('aggregate_contacts_stats', () => {
  it('totals the newest snapshot per folder, photos included', () => {
    const stats = aggregate_contacts_stats(
      input(
        contacts_snapshot([
          contact('c1', 'src-default', 100, 150),
          contact('c2', 'src-default', 50),
          contact('c3', 'src-sub', 100),
        ]),
      ),
    );

    expect(stats).toMatchObject({
      owner_id: CONTACTS_MAILBOX,
      snapshot_count: 1,
      total_contacts: 3,
      total_size_bytes: 400,
      photo_count: 1,
      photo_size_bytes: 150,
    });
    expect(stats.folders).toEqual([
      {
        folder_id: 'src-default',
        folder_name: 'Contacts',
        contact_count: 2,
        total_size_bytes: 300,
        photo_count: 1,
        photo_size_bytes: 150,
      },
      {
        folder_id: 'src-sub',
        folder_name: 'Sub',
        contact_count: 1,
        total_size_bytes: 100,
        photo_count: 0,
        photo_size_bytes: 0,
      },
    ]);
  });

  it('names a nested folder by its path and a folder the list lacks by its ID', () => {
    const stats = aggregate_contacts_stats(
      input(
        contacts_snapshot(
          [contact('c1', 'src-gone', 10)],
          [
            { folder_id: 'src-default', display_name: 'Contacts', path: [] },
            { folder_id: 'src-leaf', display_name: 'Leaf', path: ['Team', 'Leaf'] },
          ],
        ),
      ),
    );

    expect(stats.folders.map((f) => [f.folder_name, f.contact_count])).toEqual([
      ['Contacts', 0],
      ['Team/Leaf', 0],
      ['src-gone', 1],
    ]);
  });

  it('renames the month item count to contact_count', () => {
    const stats = aggregate_contacts_stats(input(contacts_snapshot([])));

    expect(stats.monthly_breakdown).toEqual([
      { month: '2025-01', snapshot_count: 1, contact_count: 3, size_bytes: 400 },
    ]);
  });

  it('reports zero totals and no folders for a mailbox never backed up', () => {
    const stats = aggregate_contacts_stats({
      history: { owner_id: CONTACTS_MAILBOX, snapshot_count: 0 },
      months: [],
      newest: undefined,
    });

    expect(stats).toEqual({
      owner_id: CONTACTS_MAILBOX,
      snapshot_count: 0,
      total_contacts: 0,
      total_size_bytes: 0,
      photo_count: 0,
      photo_size_bytes: 0,
      folders: [],
      monthly_breakdown: [],
    });
  });
});
