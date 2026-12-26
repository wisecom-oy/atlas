import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type {
  SharePointManifestEntry,
  SharePointSnapshotManifest,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { SharePointCatalogService } from '@/services/catalog/catalog.service';

/** Summary and permission listings read back from manifests stored in the in-memory tenant. */

const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const GRANT = { roles: ['write'], granted_to: { type: 'user' as const, id: 'user-object-id' } };

function entry(file_id: string, fields: Partial<SharePointManifestEntry> = {}) {
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id}.docx`,
    parent_path: '/Shared',
    size_bytes: 10,
    backup_at: '2026-01-01T00:00:00.000Z',
    change_type: 'created',
    ...fields,
  } satisfies SharePointManifestEntry;
}

function manifest(snapshot_id: string, day: number, entries: SharePointManifestEntry[]) {
  return {
    id: `id-${snapshot_id}`,
    tenant_id: 'tenant-1',
    site_id: SITE,
    site_url: 'https://contoso.sharepoint.com/sites/Example',
    site_display_name: 'Example',
    snapshot_id,
    created_at: new Date(Date.UTC(2026, 0, day)),
    total_files: entries.length,
    total_size_bytes: 10 * entries.length,
    entries,
  } satisfies SharePointSnapshotManifest;
}

async function catalog_over(manifests_to_store: SharePointSnapshotManifest[]) {
  const harness = in_memory_tenant_context();
  const manifests = new S3SharePointManifestRepository();
  for (const stored of manifests_to_store) await manifests.save(harness.ctx, stored);
  const factory = {
    create: async () => harness.ctx,
    create_readonly: async () => harness.ctx,
  } as unknown as TenantContextFactory;
  return new SharePointCatalogService(
    factory,
    manifests,
    new S3SharePointFileVersionIndexRepository(),
  );
}

describe('SharePointCatalogService.list_sharepoint_snapshot_summaries', () => {
  it('lists each snapshot from the summary index, newest first, with the site details', async () => {
    const catalog = await catalog_over([
      manifest('sp-snap-1', 1, [entry('f1')]),
      manifest('sp-snap-2', 2, [entry('f1'), entry('f2')]),
    ]);

    const summaries = await catalog.list_sharepoint_snapshot_summaries('tenant-1', SITE);

    expect(summaries.map((summary) => [summary.snapshot_id, summary.total_files])).toEqual([
      ['sp-snap-2', 2],
      ['sp-snap-1', 1],
    ]);
    expect(summaries[0]).toMatchObject({ site_display_name: 'Example' });
  });
});

describe('SharePointCatalogService.list_sharepoint_permissions', () => {
  it('lists the permissions of the newest snapshot when none is named', async () => {
    const catalog = await catalog_over([
      manifest('sp-snap-1', 1, [entry('f1')]),
      manifest('sp-snap-2', 2, [entry('f1', { permissions: [GRANT] })]),
    ]);

    const listing = await catalog.list_sharepoint_permissions('tenant-1', SITE);

    expect(listing.snapshot_id).toBe('sp-snap-2');
    expect(listing.items).toEqual([
      {
        file_id: 'f1',
        drive_id: 'drive-1',
        path: '/Shared/f1.docx',
        kind: 'file',
        permissions: [GRANT],
      },
    ]);
  });

  it('lists the permissions as they stood at a named snapshot', async () => {
    const catalog = await catalog_over([
      manifest('sp-snap-1', 1, [entry('f1')]),
      manifest('sp-snap-2', 2, [entry('f1', { permissions: [GRANT] })]),
    ]);

    const listing = await catalog.list_sharepoint_permissions('tenant-1', SITE, 'sp-snap-1');

    expect(listing.snapshot_id).toBe('sp-snap-1');
    expect(listing.items).toEqual([]);
  });

  it('fails with NotFoundError for a site without snapshots', async () => {
    const catalog = await catalog_over([]);

    await expect(catalog.list_sharepoint_permissions('tenant-1', SITE)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('SharePointCatalogService.list_sharepoint_snapshot_items (issue #1169)', () => {
  it('pages through the newest entry of every item, leaving deleted ones out', async () => {
    const catalog = await catalog_over([
      manifest('sp-snap-1', 1, [entry('f1'), entry('f2'), entry('f3')]),
      manifest('sp-snap-2', 2, [entry('f2', { change_type: 'deleted' }), entry('f4')]),
    ]);

    const pages: string[][] = [];
    const listing = catalog.list_sharepoint_snapshot_items('tenant-1', SITE, 'sp-snap-2', 2);
    for await (const page of listing) pages.push(page.map((item) => item.file_id));

    expect(pages).toEqual([['f4', 'f1'], ['f3']]);
  });
});
