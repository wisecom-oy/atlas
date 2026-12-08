import { describe, it, expect, vi } from 'vitest';
import type { Container } from 'inversify';
import { GraphUnavailableError, StorageFullError } from '@wisecom/atlas-types';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';

/**
 * Issue #1012: a SharePoint site-tree backup stopped part-way rejects with the results of the sites
 * it finished, camelised like the array `backup()` resolves with.
 */
const SITE_ID = 'example.sharepoint.com,site-guid,web-guid';
const FINISHED = [{ site_id: 'root', summary: { files_stored: 3, healthy: true } }];
const CAMELISED = [{ siteId: 'root', summary: { filesStored: 3, healthy: true } }];

function api_rejecting_with(error: Error) {
  const services: Record<string, unknown> = {
    SharePointSiteTreeBackupUseCase: { backup_site_tree: vi.fn().mockRejectedValue(error) },
  };
  const container = {
    get: (token: symbol) => services[token.description!] ?? {},
  } as unknown as Container;
  return create_sharepoint_api('tenant-1', container);
}

describe('sharepoint.backup rejected part-way through a site tree', () => {
  it('camelises the finished sites on StorageFullError and keeps the owner fields', async () => {
    const full = new StorageFullError({
      failed_owner: 'https://example.sharepoint.com/sites/Example/SubB',
      unattempted_owners: ['https://example.sharepoint.com/sites/Example/SubC'],
      completed_results: FINISHED,
    });

    const error = await api_rejecting_with(full)
      .backup(SITE_ID, { includeSubsites: true })
      .catch((err: unknown) => err);

    expect(error).toBe(full);
    expect(full.completed_results).toEqual(CAMELISED);
    expect(full.failed_owner).toBe('https://example.sharepoint.com/sites/Example/SubB');
    expect(Object.prototype.propertyIsEnumerable.call(full, 'completed_results')).toBe(false);
  });

  it('camelises both the finished sites and the stopped site on a Graph outage', async () => {
    const outage = new GraphUnavailableError(
      'Microsoft Graph was unavailable after 12 retries over 1411 s: HTTP 503',
      { retries: 12, elapsed_ms: 1_411_000 },
      { status_code: 503, partial_result: { site_id: 'subb', interrupted: false } },
    );
    Object.defineProperty(outage, 'completed_results', { value: FINISHED, configurable: true });

    const error = await api_rejecting_with(outage)
      .backup(SITE_ID, { includeSubsites: true })
      .catch((err: unknown) => err);

    expect(error).toBe(outage);
    expect(outage.partial_result).toEqual({ siteId: 'subb', interrupted: false });
    expect(outage.completed_results).toEqual(CAMELISED);
  });
});
