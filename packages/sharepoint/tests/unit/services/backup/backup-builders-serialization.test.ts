import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type {
  ManifestObjectLockPolicy,
  SharePointDeltaItem,
  SharePointFileVersionRecord,
} from '@wisecom/atlas-types';
import {
  build_deleted_entry,
  build_delta_cursor,
  build_empty_result,
  build_run_version_indexes,
  build_snapshot_manifest,
  build_stored_entry,
  build_success_result,
  unscanned_run_figures,
} from '@/services/backup/backup-builders';

// Stored manifests and cursors are compared and hashed as JSON, so their key order is part of the
// format. These strings were produced by the per-provider builders before #1070 shared them.

const OBJECT_LOCK: ManifestObjectLockPolicy = {
  requested: { mode: 'GOVERNANCE', retention_days: 7 },
  effective: { mode: 'GOVERNANCE', retain_until: '2025-03-22T10:00:00.000Z' },
};

const ITEM: SharePointDeltaItem = {
  item_id: 'item-1',
  drive_id: 'drive-1',
  file_name: 'report.docx',
  parent_path: '/Shared Documents',
  size_bytes: 2048,
  kind: 'file',
  deleted: false,
  web_url: 'https://example.invalid/report.docx',
  last_modified_at: '2025-03-01T00:00:00Z',
  etag: 'e1',
  file_system_info: { created_at: '2025-01-01T00:00:00Z' },
  created_by: { display_name: 'Creator' },
  last_modified_by: { display_name: 'Editor' },
};

const RUN = { tenant_id: 't1', site_id: 'site-1', snapshot_id: 'snap-1' };

const FIGURES = {
  libraries_scanned: 2,
  files_stored: 3,
  files_deduplicated: 1,
  deleted_items: 1,
  versions_stored: 4,
  versions_unavailable: 0,
  errors: [],
  warnings: ['w'],
  interrupted: false,
  healthy: true,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-03-15T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SharePoint backup builders serialization', () => {
  it('keeps the manifest entry key order', () => {
    expect(JSON.stringify(build_deleted_entry(ITEM, 'deleted', 'Documents'))).toBe(
      '{"file_id":"item-1","drive_id":"drive-1","library_name":"Documents","file_name":"report.docx","parent_path":"/Shared Documents","size_bytes":2048,"backup_at":"2025-03-15T10:00:00.000Z","change_type":"deleted","web_url":"https://example.invalid/report.docx","last_modified_at":"2025-03-01T00:00:00Z","etag":"e1","file_system_info":{"created_at":"2025-01-01T00:00:00Z"},"created_by":{"display_name":"Creator"},"last_modified_by":{"display_name":"Editor"}}',
    );
    expect(JSON.stringify(build_stored_entry(ITEM, 'key-1', 'sum-1', 'created', 'Documents'))).toBe(
      '{"file_id":"item-1","drive_id":"drive-1","library_name":"Documents","file_name":"report.docx","parent_path":"/Shared Documents","size_bytes":2048,"storage_key":"key-1","checksum":"sum-1","backup_at":"2025-03-15T10:00:00.000Z","change_type":"created","web_url":"https://example.invalid/report.docx","last_modified_at":"2025-03-01T00:00:00Z","etag":"e1","file_system_info":{"created_at":"2025-01-01T00:00:00Z"},"created_by":{"display_name":"Creator"},"last_modified_by":{"display_name":"Editor"}}',
    );
  });

  it('keeps the snapshot manifest key order', () => {
    const entries = [build_stored_entry(ITEM, 'key-1', 'sum-1', 'created', 'Documents')];
    const full = build_snapshot_manifest(RUN, entries, {
      created_at: new Date('2025-03-15T09:00:00Z'),
      site_url: 'https://example.invalid/sites/team',
      site_display_name: 'Team',
      object_lock: OBJECT_LOCK,
    });
    const bare = build_snapshot_manifest(RUN, [], {
      created_at: new Date('2025-03-15T09:00:00Z'),
    });
    expect(JSON.stringify(full)).toBe(
      '{"id":"site-1-snap-1","tenant_id":"t1","site_id":"site-1","site_url":"https://example.invalid/sites/team","site_display_name":"Team","snapshot_id":"snap-1","created_at":"2025-03-15T09:00:00.000Z","total_files":1,"total_size_bytes":2048,"object_lock":{"requested":{"mode":"GOVERNANCE","retention_days":7},"effective":{"mode":"GOVERNANCE","retain_until":"2025-03-22T10:00:00.000Z"}},"entries":[{"file_id":"item-1","drive_id":"drive-1","library_name":"Documents","file_name":"report.docx","parent_path":"/Shared Documents","size_bytes":2048,"storage_key":"key-1","checksum":"sum-1","backup_at":"2025-03-15T10:00:00.000Z","change_type":"created","web_url":"https://example.invalid/report.docx","last_modified_at":"2025-03-01T00:00:00Z","etag":"e1","file_system_info":{"created_at":"2025-01-01T00:00:00Z"},"created_by":{"display_name":"Creator"},"last_modified_by":{"display_name":"Editor"}}]}',
    );
    expect(JSON.stringify(bare)).toBe(
      '{"id":"site-1-snap-1","tenant_id":"t1","site_id":"site-1","snapshot_id":"snap-1","created_at":"2025-03-15T09:00:00.000Z","total_files":0,"total_size_bytes":0,"entries":[]}',
    );
  });

  it('keeps the delta cursor key order', () => {
    const tracking = {
      previous_path_by_file_id: { 'item-1': '/Shared Documents' },
      previous_name_by_file_id: { 'item-1': 'report.docx' },
      previous_etag_by_file_id: { 'item-1': 'e1' },
      previous_kind_by_file_id: { 'item-1': 'file' as const },
      permission_digest_by_item_id: { 'item-1': 'd1' },
      folder_color_by_item_id: {},
      folder_by_item_id: {},
    };
    const versions = { watermarks: { 'item-1': 'w1' }, pending: {}, rows: new Map() };
    const run = { ...RUN, delta_link_by_drive: { 'drive-1': 'link-1' }, versions };
    const bound = build_delta_cursor(run, tracking, {}, 'snap-1');
    const unbound = build_delta_cursor(run, tracking, {}, null);
    expect(JSON.stringify(bound)).toBe(
      '{"site_id":"site-1","delta_link_by_drive":{"drive-1":"link-1"},"previous_path_by_file_id":{"item-1":"/Shared Documents"},"previous_name_by_file_id":{"item-1":"report.docx"},"previous_etag_by_file_id":{"item-1":"e1"},"previous_kind_by_file_id":{"item-1":"file"},"permission_digest_by_item_id":{"item-1":"d1"},"folder_color_by_item_id":{},"folder_by_item_id":{},"version_watermark_by_file_id":{"item-1":"w1"},"pending_versions_by_file_id":{},"failed_items":{},"updated_at":"2025-03-15T10:00:00.000Z","snapshot_id":"snap-1"}',
    );
    expect(JSON.stringify(unbound)).toBe(
      '{"site_id":"site-1","delta_link_by_drive":{"drive-1":"link-1"},"previous_path_by_file_id":{"item-1":"/Shared Documents"},"previous_name_by_file_id":{"item-1":"report.docx"},"previous_etag_by_file_id":{"item-1":"e1"},"previous_kind_by_file_id":{"item-1":"file"},"permission_digest_by_item_id":{"item-1":"d1"},"folder_color_by_item_id":{},"folder_by_item_id":{},"version_watermark_by_file_id":{"item-1":"w1"},"pending_versions_by_file_id":{},"failed_items":{},"updated_at":"2025-03-15T10:00:00.000Z","snapshot_id":null}',
    );
  });

  it('keeps the backup result key order', () => {
    const snapshot = build_snapshot_manifest(RUN, [], {
      created_at: new Date('2025-03-15T09:00:00Z'),
    });
    const success = build_success_result('site-1', snapshot, FIGURES);
    const empty = build_empty_result('site-1', FIGURES, true, 'no_changes');
    const unscanned = unscanned_run_figures({
      errors: [],
      warnings: [],
      interrupted: true,
      healthy: false,
    });
    expect(JSON.stringify(success)).toBe(
      '{"site_id":"site-1","snapshot":{"id":"site-1-snap-1","tenant_id":"t1","site_id":"site-1","snapshot_id":"snap-1","created_at":"2025-03-15T09:00:00.000Z","total_files":0,"total_size_bytes":0,"entries":[]},"interrupted":false,"summary":{"libraries_scanned":2,"files_changed":0,"files_stored":3,"files_deduplicated":1,"deleted_items":1,"cursor_updated":true,"snapshot_created":true,"versions_stored":4,"versions_unavailable":0,"errors":[],"warnings":["w"],"healthy":true}}',
    );
    expect(JSON.stringify(empty)).toBe(
      '{"site_id":"site-1","interrupted":false,"summary":{"libraries_scanned":2,"files_changed":0,"files_stored":3,"files_deduplicated":1,"deleted_items":1,"cursor_updated":true,"snapshot_created":false,"no_snapshot_reason":"no_changes","versions_stored":4,"versions_unavailable":0,"errors":[],"warnings":["w"],"healthy":true}}',
    );
    expect(JSON.stringify(unscanned)).toBe(
      '{"libraries_scanned":0,"files_stored":0,"files_deduplicated":0,"deleted_items":0,"versions_stored":0,"versions_unavailable":0,"errors":[],"warnings":[],"interrupted":true,"healthy":false}',
    );
  });

  it('keeps the run version index key order', () => {
    const row: SharePointFileVersionRecord = {
      snapshot_id: 'snap-0',
      backup_at: '2025-03-14T10:00:00.000Z',
      drive_id: 'drive-1',
      file_name: 'report.docx',
      parent_path: '/Shared Documents',
      version_id: 'v1',
      size_bytes: 1024,
      change_type: 'updated',
    };
    const entries = [build_stored_entry(ITEM, 'key-1', 'sum-1', 'created', 'Documents')];
    const indexes = build_run_version_indexes(RUN, entries, new Map([['item-1', [row]]]));
    expect(JSON.stringify(indexes)).toBe(
      '[{"file_id":"item-1","site_id":"site-1","versions":[{"snapshot_id":"snap-1","backup_at":"2025-03-15T10:00:00.000Z","drive_id":"drive-1","file_name":"report.docx","parent_path":"/Shared Documents","size_bytes":2048,"change_type":"created","web_url":"https://example.invalid/report.docx","storage_key":"key-1","checksum":"sum-1","etag":"e1","last_modified_at":"2025-03-01T00:00:00Z"},{"snapshot_id":"snap-0","backup_at":"2025-03-14T10:00:00.000Z","drive_id":"drive-1","file_name":"report.docx","parent_path":"/Shared Documents","version_id":"v1","size_bytes":1024,"change_type":"updated"}]}]',
    );
  });
});
