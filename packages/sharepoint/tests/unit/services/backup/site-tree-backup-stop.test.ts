import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'reflect-metadata';
import {
  AuthError,
  GraphUnavailableError,
  StorageFullError,
  ThrottledError,
  type SharePointBackupResult,
  type SharePointBackupUseCase,
  type SharePointSite,
  type SharePointSiteConnector,
} from '@wisecom/atlas-types';
import { SharePointSiteTreeBackupService } from '@/services/backup/site-tree-backup.service';

/**
 * Issue #1012: a site-tree backup stopped part-way by full storage or a Graph outage dropped the
 * results of the sites it had already backed up, though each had committed its snapshot, and did
 * not name the site it stopped on.
 */

const ROOT_URL = 'https://example.sharepoint.com/sites/Example';

function site(id: string): SharePointSite {
  return { site_id: id, site_url: `${ROOT_URL}/${id}`, display_name: id, kind: 'site' };
}

function make_result(site_id: string): SharePointBackupResult {
  return {
    site_id,
    snapshot: undefined,
    interrupted: false,
    summary: {
      libraries_scanned: 1,
      files_changed: 0,
      files_stored: 0,
      files_deduplicated: 0,
      deleted_items: 0,
      cursor_updated: true,
      snapshot_created: true,
      versions_stored: 0,
      versions_unavailable: 0,
      errors: [],
      warnings: [],
      healthy: true,
    },
  };
}

function outage(partial_result: unknown): GraphUnavailableError {
  return new GraphUnavailableError(
    'Microsoft Graph was unavailable after 12 retries over 1411 s: HTTP 503',
    { retries: 12, elapsed_ms: 1_411_000 },
    { status_code: 503, partial_result },
  );
}

const [SUB_A, SUB_B, SUB_C] = [site('SubA'), site('SubB'), site('SubC')];

describe('SharePointSiteTreeBackupService, a run stopped part-way', () => {
  let connector: SharePointSiteConnector;
  let backup: SharePointBackupUseCase;
  let service: SharePointSiteTreeBackupService;

  beforeEach(() => {
    connector = {
      list_subsites: vi
        .fn()
        .mockResolvedValue({ sites: [SUB_A, SUB_B, SUB_C], warnings: [], errors: [] }),
    } as unknown as SharePointSiteConnector;
    backup = {
      backup_site: vi.fn(async (_t: string, site_id: string) => make_result(site_id)),
    } as unknown as SharePointBackupUseCase;
    service = new SharePointSiteTreeBackupService(connector, backup);
  });

  /** Runs the tree with subsites and returns what it rejected with. */
  function run_tree(options = {}): Promise<unknown> {
    return service
      .backup_site_tree('t', 'root', { include_subsites: true, site_url: ROOT_URL, ...options })
      .catch((err: unknown) => err);
  }

  it('carries the finished sites and names the site that met full storage', async () => {
    vi.mocked(backup.backup_site)
      .mockResolvedValueOnce(make_result('root'))
      .mockResolvedValueOnce(make_result('suba'))
      .mockRejectedValueOnce(new StorageFullError());

    const error = await run_tree();

    expect(error).toBeInstanceOf(StorageFullError);
    expect(error).toMatchObject({
      code: 'ATLAS_STORAGE_FULL',
      failed_owner: SUB_B.site_url,
      unattempted_owners: [SUB_C.site_url],
    });
    const { completed_results } = error as StorageFullError;
    expect((completed_results as SharePointBackupResult[]).map((r) => r.site_id)).toEqual([
      'root',
      'suba',
    ]);
    expect(Object.prototype.propertyIsEnumerable.call(error, 'completed_results')).toBe(false);
  });

  it('names the root and every subsite when the root met full storage', async () => {
    vi.mocked(backup.backup_site).mockRejectedValueOnce(new StorageFullError());

    const error = await run_tree();

    expect(error).toMatchObject({
      failed_owner: ROOT_URL,
      unattempted_owners: [SUB_A.site_url, SUB_B.site_url, SUB_C.site_url],
    });
    expect((error as StorageFullError).completed_results).toBeUndefined();
  });

  it('names the failed site of a single-site run and nothing else', async () => {
    vi.mocked(backup.backup_site).mockRejectedValueOnce(new StorageFullError());

    const error = await service.backup_site_tree('t', 'Root').catch((err: unknown) => err);

    expect(error).toMatchObject({ failed_owner: 'root', unattempted_owners: [] });
    expect((error as StorageFullError).completed_results).toBeUndefined();
  });

  it('adds the finished sites to a subsite outage and keeps its own partial result', async () => {
    const stopped = outage(make_result('subb'));
    vi.mocked(backup.backup_site)
      .mockResolvedValueOnce(make_result('root'))
      .mockResolvedValueOnce(make_result('suba'))
      .mockRejectedValueOnce(stopped);

    const error = await run_tree();

    expect(error).toBeInstanceOf(GraphUnavailableError);
    expect(error).toMatchObject({ code: 'ATLAS_GRAPH_UNAVAILABLE', status_code: 503 });
    const { partial_result, completed_results } = error as GraphUnavailableError;
    expect((partial_result as SharePointBackupResult).site_id).toBe('subb');
    expect((completed_results as SharePointBackupResult[]).map((r) => r.site_id)).toEqual([
      'root',
      'suba',
    ]);
    expect(stopped.completed_results).toBeUndefined();
  });

  it('keeps the class of a throttle outage', async () => {
    vi.mocked(backup.backup_site)
      .mockResolvedValueOnce(make_result('root'))
      .mockRejectedValueOnce(new ThrottledError('kept throttling', 30_000));

    const error = await run_tree();

    expect(error).toBeInstanceOf(ThrottledError);
    expect(error).toMatchObject({ retry_after_ms: 30_000 });
    expect(
      ((error as ThrottledError).completed_results as SharePointBackupResult[]).map(
        (r) => r.site_id,
      ),
    ).toEqual(['root']);
  });

  it('rethrows any other subsite failure unchanged', async () => {
    const refused = new AuthError('refused');
    vi.mocked(backup.backup_site)
      .mockResolvedValueOnce(make_result('root'))
      .mockRejectedValueOnce(refused);

    expect(await run_tree()).toBe(refused);
  });
});
