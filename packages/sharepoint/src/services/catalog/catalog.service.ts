import { inject, injectable } from 'inversify';
import type {
  DrivePermissionListing,
  SharePointCatalogUseCase,
  SharePointFileVersionIndexRepository,
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointSnapshotManifest,
  SharePointSnapshotSummary,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  list_drive_file_versions,
  list_drive_snapshot_summaries,
  list_drive_snapshots,
  type DriveCatalogDeps,
} from '@wisecom/atlas-drive/catalog/catalog-queries';
import { list_drive_permissions } from '@wisecom/atlas-drive/catalog/permission-listing';
import { list_drive_snapshot_items } from '@wisecom/atlas-drive/catalog/snapshot-item-pages';
import { sharepoint_manifest_lookup } from '@/services/shared/manifest-lookup';

/** Lists SharePoint snapshots and per-file version history from manifest and index repositories. */
@injectable()
export class SharePointCatalogService implements SharePointCatalogUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: SharePointManifestRepository,
    @inject(SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _indexes: SharePointFileVersionIndexRepository,
  ) {}

  /** Returns snapshot manifests for the site, newest first. */
  async list_sharepoint_snapshots(
    tenant_id: string,
    site_id: string,
  ): Promise<SharePointSnapshotManifest[]> {
    return list_drive_snapshots(this.catalog_deps(), tenant_id, site_id);
  }

  /** Returns the site's snapshots from its summary index, newest first, without entries. */
  async list_sharepoint_snapshot_summaries(
    tenant_id: string,
    site_id: string,
  ): Promise<SharePointSnapshotSummary[]> {
    return list_drive_snapshot_summaries(
      this._tenant_factory,
      (ctx, id) => this._manifests.list_snapshot_summaries(ctx, id),
      tenant_id,
      site_id,
    );
  }

  /** Yields the live items a snapshot's folded chain holds, `page_size` at a time. */
  list_sharepoint_snapshot_items(
    tenant_id: string,
    site_id: string,
    snapshot_id: string,
    page_size: number,
  ): AsyncGenerator<SharePointManifestEntry[]> {
    return list_drive_snapshot_items(
      {
        tenant_factory: this._tenant_factory,
        manifests: sharepoint_manifest_lookup(this._manifests),
      },
      tenant_id,
      site_id,
      snapshot_id,
      page_size,
    );
  }

  /** Resolves `file_ref` to a Graph file id (or path) and returns stored version rows. */
  async list_sharepoint_file_versions(
    tenant_id: string,
    site_id: string,
    file_ref: string,
  ): Promise<SharePointFileVersionRecord[]> {
    const versions = await list_drive_file_versions(
      this.catalog_deps(),
      tenant_id,
      site_id,
      file_ref,
    );
    return [...versions];
  }

  /** Returns each item's captured non-inherited permissions at a snapshot, the newest by default. */
  async list_sharepoint_permissions(
    tenant_id: string,
    site_id: string,
    snapshot_id?: string,
  ): Promise<DrivePermissionListing> {
    return list_drive_permissions(
      {
        tenant_factory: this._tenant_factory,
        manifests: sharepoint_manifest_lookup(this._manifests),
      },
      tenant_id,
      site_id,
      snapshot_id,
    );
  }

  private catalog_deps(): DriveCatalogDeps<SharePointSnapshotManifest> {
    return {
      tenant_factory: this._tenant_factory,
      list_snapshots: (ctx, site_id) =>
        this._manifests.list_readable_snapshots_by_site(ctx, site_id),
      list_indexes: (ctx, site_id) => this._indexes.list_readable_by_site(ctx, site_id),
    };
  }
}
