import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { build_drive_stored_entry } from '@/backup/snapshot-build/item-entries';
import { build_drive_run_version_indexes } from '@/backup/snapshot-build/run-version-indexes';
import {
  BUILD_TIME,
  ONEDRIVE_OWNER,
  SHAREPOINT_SITE,
  described_item,
  earlier_version_row,
  plain_entry,
} from './provider-output.fixtures';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BUILD_TIME);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('build_drive_run_version_indexes', () => {
  it('starts rows only for entries that recorded file content', () => {
    const entries = [
      plain_entry('file', { storage_key: 'k', checksum: 'c' }),
      plain_entry('folder', { kind: 'folder' }),
      plain_entry('shared', { change_type: 'permissions_changed' }),
    ];
    const indexes = build_drive_run_version_indexes(ONEDRIVE_OWNER, 'snap-1', entries, new Map());

    expect(indexes.map((index) => index.file_id)).toEqual(['file']);
    expect(indexes[0]?.versions[0]?.snapshot_id).toBe('snap-1');
  });

  it('adds downloaded version rows after the entry row, and alone for files without an entry', () => {
    const row = earlier_version_row('/');
    const collected = new Map([
      ['file', [row]],
      ['other', [row]],
    ]);
    const indexes = build_drive_run_version_indexes(
      SHAREPOINT_SITE,
      'snap-1',
      [plain_entry('file')],
      collected,
    );

    expect(indexes.map((index) => [index.file_id, index.versions.length])).toEqual([
      ['file', 2],
      ['other', 1],
    ]);
    expect(indexes[0]?.versions[1]).toBe(row);
    expect(indexes[1]?.site_id).toBe('site-1');
  });
});

describe('index serialization matches what each provider wrote before #1070', () => {
  const VERSION_ROWS = (parent_path: string): string =>
    `"versions":[{"snapshot_id":"snap-1","backup_at":"2025-03-15T10:00:00.000Z","drive_id":"drive-1","file_name":"report.docx","parent_path":"${parent_path}","size_bytes":2048,"change_type":"created","web_url":"https://example.invalid/report.docx","storage_key":"key-1","checksum":"sum-1","etag":"e1","last_modified_at":"2025-03-01T00:00:00Z"},{"snapshot_id":"snap-0","backup_at":"2025-03-14T10:00:00.000Z","drive_id":"drive-1","file_name":"report.docx","parent_path":"${parent_path}","version_id":"v1","size_bytes":1024,"change_type":"updated"}]`;

  it('reproduces a OneDrive index', () => {
    const item = described_item('/Documents');
    const entries = [build_drive_stored_entry(item, 'key-1', 'sum-1', 'created', {})];
    const collected = new Map([['item-1', [earlier_version_row('/Documents')]]]);
    const indexes = build_drive_run_version_indexes(ONEDRIVE_OWNER, 'snap-1', entries, collected);

    expect(JSON.stringify(indexes)).toBe(
      `[{"file_id":"item-1","owner_id":"owner-1",${VERSION_ROWS('/Documents')}}]`,
    );
  });

  it('reproduces a SharePoint index', () => {
    const item = described_item('/Shared Documents');
    const placement = { library_name: 'Documents' };
    const entries = [build_drive_stored_entry(item, 'key-1', 'sum-1', 'created', placement)];
    const collected = new Map([['item-1', [earlier_version_row('/Shared Documents')]]]);
    const indexes = build_drive_run_version_indexes(SHAREPOINT_SITE, 'snap-1', entries, collected);

    expect(JSON.stringify(indexes)).toBe(
      `[{"file_id":"item-1","site_id":"site-1",${VERSION_ROWS('/Shared Documents')}}]`,
    );
  });
});
