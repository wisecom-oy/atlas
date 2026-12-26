import { inject, injectable } from 'inversify';
import type {
  DriveVersionRestoreOptions,
  DriveVersionRestoreResult,
  SharePointFileVersionIndexRepository,
  SharePointManifestRepository,
  SharePointSiteConnector,
  SharePointVersionRestoreUseCase,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { restore_drive_version } from '@wisecom/atlas-drive/restore/version-restore';
import { read_restore_content } from '@wisecom/atlas-drive/restore/restore-content-read';
import { ensure_sharepoint_folder_path } from '@/services/restore/restore-folder-path';
import { route_versions_to_libraries } from '@/services/restore/version-library-routing';

/** Pushes stored SharePoint version bytes back into a live drive. */
@injectable()
export class SharePointVersionRestoreService implements SharePointVersionRestoreUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(SHAREPOINT_CONNECTOR_TOKEN) private readonly _connector: SharePointSiteConnector,
    @inject(SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _indexes: SharePointFileVersionIndexRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: SharePointManifestRepository,
  ) {}

  /** Restores one stored version, or every file's last version before a cutoff. */
  async restore_sharepoint_version(
    tenant_id: string,
    site_id: string,
    options: DriveVersionRestoreOptions,
  ): Promise<DriveVersionRestoreResult> {
    return restore_drive_version(
      {
        workload: 'sharepoint',
        tenant_factory: this._tenant_factory,
        leases: this._leases,
        connector: this._connector,
        list_indexes: (ctx, id) => this._indexes.list_readable_by_site(ctx, id),
        download_blob: read_restore_content,
        ensure_folder_path: (library, parent_path, folder_ids) =>
          ensure_sharepoint_folder_path(this._connector, library, parent_path, folder_ids),
        route_versions: (ctx, site, selected, restore_options) =>
          route_versions_to_libraries(
            { connector: this._connector, manifests: this._manifests, ctx, site },
            selected,
            restore_options,
          ),
      },
      tenant_id,
      site_id,
      options,
    );
  }
}
