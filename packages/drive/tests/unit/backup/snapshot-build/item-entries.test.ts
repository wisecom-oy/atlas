import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  build_drive_item_entry,
  build_drive_stored_entry,
} from '@/backup/snapshot-build/item-entries';
import {
  BUILD_TIME,
  ONEDRIVE_DELETED_ENTRY_JSON,
  ONEDRIVE_STORED_ENTRY_JSON,
  SHAREPOINT_DELETED_ENTRY_JSON,
  SHAREPOINT_STORED_ENTRY_JSON,
  described_item,
} from './provider-output.fixtures';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BUILD_TIME);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('build_drive_item_entry', () => {
  it('records the item without a content reference', () => {
    const entry = build_drive_item_entry(described_item('/Documents'), 'deleted', {});

    expect(entry.change_type).toBe('deleted');
    expect(entry.backup_at).toBe('2025-03-15T10:00:00.000Z');
    expect(entry).not.toHaveProperty('storage_key');
    expect(entry).not.toHaveProperty('checksum');
  });

  it('leaves out the descriptive fields the item does not carry', () => {
    const bare = {
      item_id: 'item-1',
      drive_id: 'drive-1',
      file_name: 'a.txt',
      parent_path: '/',
      size_bytes: 1,
      kind: 'file' as const,
      deleted: true,
    };
    const entry = build_drive_item_entry(bare, 'deleted', {});

    expect(Object.keys(entry)).toEqual([
      'file_id',
      'drive_id',
      'file_name',
      'parent_path',
      'size_bytes',
      'backup_at',
      'change_type',
    ]);
  });

  it('writes the provider placement right after drive_id', () => {
    const entry = build_drive_item_entry(described_item('/'), 'deleted', { library_name: 'Docs' });

    expect(Object.keys(entry).slice(0, 4)).toEqual([
      'file_id',
      'drive_id',
      'library_name',
      'file_name',
    ]);
    expect(entry.library_name).toBe('Docs');
  });
});

describe('build_drive_stored_entry', () => {
  it('records the blob between size_bytes and backup_at', () => {
    const entry = build_drive_stored_entry(described_item('/'), 'key-1', 'sum-1', 'created', {});
    const keys = Object.keys(entry);

    expect(keys.slice(keys.indexOf('size_bytes'), keys.indexOf('backup_at') + 1)).toEqual([
      'size_bytes',
      'storage_key',
      'checksum',
      'backup_at',
    ]);
    expect(entry.storage_key).toBe('key-1');
    expect(entry.checksum).toBe('sum-1');
  });
});

describe('entry serialization matches what each provider wrote before #1070', () => {
  it('reproduces OneDrive entries', () => {
    const item = described_item('/Documents');

    expect(JSON.stringify(build_drive_item_entry(item, 'deleted', {}))).toBe(
      ONEDRIVE_DELETED_ENTRY_JSON,
    );
    expect(JSON.stringify(build_drive_stored_entry(item, 'key-1', 'sum-1', 'created', {}))).toBe(
      ONEDRIVE_STORED_ENTRY_JSON,
    );
  });

  it('reproduces SharePoint entries', () => {
    const item = described_item('/Shared Documents');
    const placement = { library_name: 'Documents' };

    expect(JSON.stringify(build_drive_item_entry(item, 'deleted', placement))).toBe(
      SHAREPOINT_DELETED_ENTRY_JSON,
    );
    expect(
      JSON.stringify(build_drive_stored_entry(item, 'key-1', 'sum-1', 'created', placement)),
    ).toBe(SHAREPOINT_STORED_ENTRY_JSON);
  });
});
