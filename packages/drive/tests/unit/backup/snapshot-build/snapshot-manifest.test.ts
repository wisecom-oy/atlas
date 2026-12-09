import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { build_drive_stored_entry } from '@/backup/snapshot-build/item-entries';
import { build_drive_snapshot_manifest } from '@/backup/snapshot-build/snapshot-manifest';
import {
  BUILD_TIME,
  OBJECT_LOCK,
  ONEDRIVE_MANIFEST_JSON,
  ONEDRIVE_OWNER,
  SHAREPOINT_MANIFEST_JSON,
  SHAREPOINT_SITE,
  described_item,
  plain_entry,
} from './provider-output.fixtures';

const RUN = { tenant_id: 't1', snapshot_id: 'snap-1' };
const CREATED_AT = new Date('2025-03-15T09:00:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BUILD_TIME);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('build_drive_snapshot_manifest', () => {
  it('names the manifest after the owning segment and snapshot', () => {
    const manifest = build_drive_snapshot_manifest(RUN, SHAREPOINT_SITE, {}, [], {
      created_at: CREATED_AT,
    });

    expect(manifest.id).toBe('site-1-snap-1');
    expect(manifest.site_id).toBe('site-1');
    expect(manifest.tenant_id).toBe('t1');
  });

  it('counts files only, but sizes every entry', () => {
    const entries = [
      plain_entry('f1', { size_bytes: 1000 }),
      plain_entry('f2', { size_bytes: 2500, change_type: 'deleted' }),
      plain_entry('folder', { size_bytes: 0, kind: 'folder' }),
    ];
    const manifest = build_drive_snapshot_manifest(RUN, ONEDRIVE_OWNER, {}, entries, {
      created_at: CREATED_AT,
    });

    expect(manifest.total_files).toBe(2);
    expect(manifest.total_size_bytes).toBe(3500);
  });

  it('leaves out object_lock when the run requested no retention', () => {
    const manifest = build_drive_snapshot_manifest(RUN, ONEDRIVE_OWNER, {}, [], {
      created_at: CREATED_AT,
      object_lock: undefined,
    });

    expect(manifest).not.toHaveProperty('object_lock');
    expect(JSON.stringify(manifest)).toBe(
      '{"id":"owner-1-snap-1","tenant_id":"t1","owner_id":"owner-1","snapshot_id":"snap-1","created_at":"2025-03-15T09:00:00.000Z","total_files":0,"total_size_bytes":0,"entries":[]}',
    );
  });
});

describe('manifest serialization matches what each provider wrote before #1070', () => {
  it('reproduces a OneDrive manifest', () => {
    const entries = [
      build_drive_stored_entry(described_item('/Documents'), 'key-1', 'sum-1', 'created', {}),
    ];
    const labels = { owner_email: 'owner@example.invalid', owner_display_name: 'Owner' };
    const manifest = build_drive_snapshot_manifest(RUN, ONEDRIVE_OWNER, labels, entries, {
      created_at: CREATED_AT,
      object_lock: OBJECT_LOCK,
    });

    expect(JSON.stringify(manifest)).toBe(ONEDRIVE_MANIFEST_JSON);
  });

  it('reproduces a SharePoint manifest', () => {
    const item = described_item('/Shared Documents');
    const placement = { library_name: 'Documents' };
    const entries = [build_drive_stored_entry(item, 'key-1', 'sum-1', 'created', placement)];
    const labels = { site_url: 'https://example.invalid/sites/team', site_display_name: 'Team' };
    const manifest = build_drive_snapshot_manifest(RUN, SHAREPOINT_SITE, labels, entries, {
      created_at: CREATED_AT,
      object_lock: OBJECT_LOCK,
    });

    expect(JSON.stringify(manifest)).toBe(SHAREPOINT_MANIFEST_JSON);
  });
});
