import { describe, it, expect, vi, beforeEach } from 'vitest';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { OneDriveConnector, OneDriveDeltaItem, TenantContext } from '@wisecom/atlas-types';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { sync_file_versions } from '@/services/versioning/version-sync';

function make_item(overrides: Partial<OneDriveDeltaItem> = {}): OneDriveDeltaItem {
  return {
    item_id: 'item-1',
    drive_id: 'drive-1',
    file_name: 'file.txt',
    parent_path: '/docs',
    size_bytes: 1234,
    etag: 'e1',
    deleted: false,
    kind: 'file',
    ...overrides,
  } as OneDriveDeltaItem;
}

function make_connector(overrides: Partial<OneDriveConnector> = {}): OneDriveConnector {
  return {
    list_file_versions: vi.fn().mockResolvedValue([]),
    download_file_version: vi.fn(),
    ...overrides,
  } as unknown as OneDriveConnector;
}

function make_ctx(): TenantContext {
  return {
    tenant_id: 'tenant-1',
    storage: {
      exists: vi.fn().mockResolvedValue(false),
      put: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      list: vi.fn(),
      delete: vi.fn(),
      begin_multipart_upload: vi.fn(),
      copy: vi.fn(),
      list_stale: vi.fn(async () => []),
      abort_incomplete_uploads: vi.fn(),
    },
    encrypt: vi.fn((data: Buffer) => data),
    decrypt: vi.fn((data: Buffer) => data),
    create_cipher: vi.fn(),
    create_content_hmac: stub_tenant_create_content_hmac,
    destroy: vi.fn(),
  } as unknown as TenantContext;
}

describe('sync_file_versions', () => {
  let connector: OneDriveConnector;
  let ctx: TenantContext;
  const item = make_item();
  const owner_id = 'owner-abc';
  const snapshot_id = 'snap-001';
  /** The capture scope over the connector and context the current test set up. */
  const scope = () => ({ connector, ctx, owner_id, snapshot_id });

  beforeEach(() => {
    ctx = make_ctx();
  });

  it('returns empty result when no versions exist', async () => {
    connector = make_connector({ list_file_versions: vi.fn().mockResolvedValue([]) });
    const result = await sync_file_versions(scope(), item, {});
    expect(result).toEqual({
      new_versions_stored: 0,
      versions_deduplicated: 0,
      versions_unavailable: 0,
      versions_failed: 0,
      records: [],
    });
  });

  it('stores new versions and returns correct counts', async () => {
    const versions = [
      { version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 500 },
      { version_id: 'v3.0', last_modified_at: '2024-02-01', size_bytes: 600 },
    ];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('content')),
    });

    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const result = await sync_file_versions(scope(), item, {});

    // Issue #1145: a run log carries no file names.
    expect(info.mock.calls).toEqual([['Stored 2 historical version(s) of a file']]);
    info.mockRestore();
    expect(result.new_versions_stored).toBe(2);
    expect(result.versions_deduplicated).toBe(0);
    expect(result.versions_unavailable).toBe(0);
    expect(result.versions_failed).toBe(0);
    expect(ctx.storage.put).toHaveBeenCalledTimes(2);
    // Rows are returned for the run's single index object instead of written per file (issue #161).
    expect(result.records.map((r) => r.version_id)).toEqual(['v2.0', 'v3.0']);
    expect(result.records[0]).toMatchObject({
      snapshot_id,
      drive_id: item.drive_id,
      file_name: item.file_name,
      change_type: 'updated',
    });
  });

  it('skips versions at or below the watermark without contacting Graph', async () => {
    const versions = [
      { version_id: 'v2.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 500 },
      { version_id: 'v3.0', last_modified_at: '2024-02-01T00:00:00Z', size_bytes: 600 },
    ];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('content')),
    });

    const result = await sync_file_versions(scope(), item, {
      watermark: {
        last_modified_at: '2024-01-01T00:00:00Z',
        version_ids: ['v2.0'],
      },
    });

    expect(connector.download_file_version).toHaveBeenCalledTimes(1);
    expect(result.records.map((r) => r.version_id)).toEqual(['v3.0']);
    expect(result.next_watermark).toEqual({
      last_modified_at: '2024-02-01T00:00:00Z',
      version_ids: ['v3.0'],
    });
  });

  it('captures only unseen version ids at the watermark timestamp', async () => {
    const versions = [
      { version_id: 'v2.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 500 },
      { version_id: 'v3.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 600 },
    ];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('content')),
    });

    const result = await sync_file_versions(scope(), item, {
      watermark: {
        last_modified_at: '2024-01-01T00:00:00Z',
        version_ids: ['v2.0'],
      },
    });

    expect(connector.download_file_version).toHaveBeenCalledTimes(1);
    expect(connector.download_file_version).toHaveBeenCalledWith(
      item.drive_id,
      item.item_id,
      'v3.0',
      600,
    );
    expect(result.next_watermark).toEqual({
      last_modified_at: '2024-01-01T00:00:00Z',
      version_ids: ['v2.0', 'v3.0'],
    });
  });

  it('upgrades a legacy timestamp without skipping equal-second versions', async () => {
    const versions = [
      { version_id: 'v2.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 500 },
      { version_id: 'v3.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 600 },
    ];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('content')),
    });

    const result = await sync_file_versions(scope(), item, {
      watermark: '2024-01-01T00:00:00Z',
    });

    expect(connector.download_file_version).toHaveBeenCalledTimes(2);
    expect(result.next_watermark).toEqual({
      last_modified_at: '2024-01-01T00:00:00Z',
      version_ids: ['v2.0', 'v3.0'],
    });
  });

  it('deduplicates when storage key already exists', async () => {
    const versions = [{ version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 500 }];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('duplicate')),
    });
    (ctx.storage.exists as ReturnType<typeof vi.fn>).mockResolvedValue(true);

    const result = await sync_file_versions(scope(), item, {});

    expect(result.versions_deduplicated).toBe(1);
    expect(result.new_versions_stored).toBe(0);
    expect(ctx.storage.put).not.toHaveBeenCalled();
    // The row is still recorded so the version stays addressable in history.
    expect(result.records.length).toBe(1);
  });

  it('counts a 404 on a version that is still listed as failed (issue #855)', async () => {
    const versions = [{ version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 500 }];
    const error_404 = Object.assign(new Error('Not Found'), { statusCode: 404 });
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockRejectedValue(error_404),
    });

    const result = await sync_file_versions(scope(), item, {});

    expect(result.versions_unavailable).toBe(0);
    expect(result.versions_failed).toBe(1);
    expect(result.records).toEqual([]);
    expect(result.next_watermark).toBeUndefined();
    expect(result.not_found?.['v2.0']?.reads).toBe(1);
  });

  it.each([404, 410])(
    'classifies a %i as unavailable once the version has left the list',
    async (status) => {
      const versions = [{ version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 500 }];
      connector = make_connector({
        list_file_versions: vi.fn().mockResolvedValueOnce(versions).mockResolvedValue([]),
        download_file_version: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: status })),
      });

      const result = await sync_file_versions(scope(), item, {});

      expect(result.versions_unavailable).toBe(1);
      expect(result.versions_failed).toBe(0);
      expect(result.not_found).toBeUndefined();
    },
  );

  it('classifies 403 errors as failed', async () => {
    const versions = [{ version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 500 }];
    const error_403 = Object.assign(new Error('Forbidden'), { statusCode: 403 });
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockRejectedValue(error_403),
    });

    const result = await sync_file_versions(scope(), item, {});

    expect(result.versions_failed).toBe(1);
    expect(result.versions_unavailable).toBe(0);
  });

  it('classifies 500 errors as failed', async () => {
    const versions = [{ version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 500 }];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockRejectedValue(new Error('Internal Server Error')),
    });

    const result = await sync_file_versions(scope(), item, {});

    expect(result.versions_failed).toBe(1);
    expect(result.versions_unavailable).toBe(0);
  });

  it('handles mixed outcomes correctly', async () => {
    const versions = [
      { version_id: 'v2.0', last_modified_at: '2024-01-01', size_bytes: 100 },
      { version_id: 'v3.0', last_modified_at: '2024-02-01', size_bytes: 200 },
      { version_id: 'v4.0', last_modified_at: '2024-03-01', size_bytes: 300 },
    ];
    const error_404 = Object.assign(new Error('Not Found'), { statusCode: 404 });
    const error_500 = Object.assign(new Error('Server Error'), { statusCode: 500 });

    connector = make_connector({
      list_file_versions: vi
        .fn()
        .mockResolvedValueOnce(versions)
        .mockResolvedValue([versions[0], versions[2]]),
      download_file_version: vi
        .fn()
        .mockImplementationOnce(stub_drive_version_download('v2-content'))
        .mockRejectedValueOnce(error_404)
        .mockRejectedValueOnce(error_500),
    });

    const result = await sync_file_versions(scope(), item, {});

    expect(result.new_versions_stored).toBe(1);
    expect(result.versions_unavailable).toBe(1);
    expect(result.versions_failed).toBe(1);
    expect(result.records.length).toBe(1);
    // v2 captured, v3 gone from the list, v4 failed: the mark stops at v3 so the
    // next run retries v4 rather than skipping past it.
    expect(result.next_watermark).toEqual({
      last_modified_at: '2024-02-01',
      version_ids: ['v3.0'],
    });
  });

  it('walks versions oldest first even though Graph returns them newest first', async () => {
    const versions = [
      { version_id: 'v4.0', last_modified_at: '2024-03-01T00:00:00Z', size_bytes: 300 },
      { version_id: 'v3.0', last_modified_at: '2024-02-01T00:00:00Z', size_bytes: 200 },
      { version_id: 'v2.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 100 },
    ];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('content')),
    });

    const result = await sync_file_versions(scope(), item, {});

    expect(result.records.map((r) => r.version_id)).toEqual(['v2.0', 'v3.0', 'v4.0']);
    expect(result.next_watermark).toEqual({
      last_modified_at: '2024-03-01T00:00:00Z',
      version_ids: ['v4.0'],
    });
  });

  it('holds the watermark back when the oldest version fails unexpectedly', async () => {
    const versions = [
      { version_id: 'v2.0', last_modified_at: '2024-01-01T00:00:00Z', size_bytes: 100 },
      { version_id: 'v3.0', last_modified_at: '2024-02-01T00:00:00Z', size_bytes: 200 },
    ];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('Server Error'), { statusCode: 500 }))
        .mockImplementationOnce(stub_drive_version_download('v3-content')),
    });

    const result = await sync_file_versions(scope(), item, {});

    // v3 is captured, but the mark must not jump the failed v2 or its retry is lost.
    expect(result.records.map((r) => r.version_id)).toEqual(['v3.0']);
    expect(result.next_watermark).toBeUndefined();
  });

  it('never treats a version without a usable timestamp as already captured', async () => {
    const versions = [{ version_id: 'v2.0', last_modified_at: '', size_bytes: 100 }];
    connector = make_connector({
      list_file_versions: vi.fn().mockResolvedValue(versions),
      download_file_version: vi.fn().mockImplementation(stub_drive_version_download('content')),
    });

    const result = await sync_file_versions(scope(), item, {
      watermark: '2030-01-01T00:00:00Z',
    });

    expect(connector.download_file_version).toHaveBeenCalledTimes(1);
    expect(result.next_watermark).toBeUndefined();
  });
});
