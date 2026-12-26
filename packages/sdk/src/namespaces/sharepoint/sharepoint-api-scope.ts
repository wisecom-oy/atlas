import type { Container } from 'inversify';
import type {
  QuarantineUseCase,
  SharePointSiteTreeBackupUseCase,
  SharePointCatalogUseCase,
  SharePointVersionRestoreUseCase,
  SharePointSaveUseCase,
  SharePointVerificationUseCase,
  SharePointDeletionUseCase,
  ReferencedContentUseCase,
  SnapshotPruneUseCase,
  SharePointStatusUseCase,
  SharePointSiteConnector,
  StatsUseCase,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_QUARANTINE_USE_CASE_TOKEN,
  SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN,
  SHAREPOINT_CATALOG_USE_CASE_TOKEN,
  SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_SAVE_USE_CASE_TOKEN,
  SHAREPOINT_VERIFICATION_USE_CASE_TOKEN,
  SHAREPOINT_DELETION_USE_CASE_TOKEN,
  SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN,
  SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  SHAREPOINT_STATUS_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  STATS_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { canonical_site_id } from '@wisecom/atlas-types/domain/sharepoint/site-id';

/** What the SharePointApi capability builders read: the tenant, its container and use cases. */
export interface SharePointApiScope {
  readonly tenant_id: string;
  /** Resolves the restore side's container for each restore call. */
  readonly container: Container;
  readonly quarantine: QuarantineUseCase;
  readonly backup: SharePointSiteTreeBackupUseCase;
  readonly verification: SharePointVerificationUseCase;
  readonly version_restore: SharePointVersionRestoreUseCase;
  readonly save: SharePointSaveUseCase;
  readonly catalog: SharePointCatalogUseCase;
  readonly deletion: SharePointDeletionUseCase;
  readonly prune: SnapshotPruneUseCase;
  readonly referenced_content: ReferencedContentUseCase;
  readonly status: SharePointStatusUseCase;
  readonly connector: SharePointSiteConnector;
  readonly stats: StatsUseCase;
  /** Resolves a site URL, hostname or composite id to its canonical composite site id. */
  readonly resolve_site_id: (site: string) => Promise<string>;
}

/** Resolves the SharePoint use cases from the container and binds the site id resolver. */
export function resolve_sharepoint_api_scope(
  tenant_id: string,
  container: Container,
): SharePointApiScope {
  const quarantine = container.get<QuarantineUseCase>(SHAREPOINT_QUARANTINE_USE_CASE_TOKEN);
  const backup = container.get<SharePointSiteTreeBackupUseCase>(
    SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN,
  );
  const verification = container.get<SharePointVerificationUseCase>(
    SHAREPOINT_VERIFICATION_USE_CASE_TOKEN,
  );
  const version_restore = container.get<SharePointVersionRestoreUseCase>(
    SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN,
  );
  const save = container.get<SharePointSaveUseCase>(SHAREPOINT_SAVE_USE_CASE_TOKEN);
  const catalog = container.get<SharePointCatalogUseCase>(SHAREPOINT_CATALOG_USE_CASE_TOKEN);
  const deletion = container.get<SharePointDeletionUseCase>(SHAREPOINT_DELETION_USE_CASE_TOKEN);
  const prune = container.get<SnapshotPruneUseCase>(SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN);
  const referenced_content = container.get<ReferencedContentUseCase>(
    SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN,
  );
  const status = container.get<SharePointStatusUseCase>(SHAREPOINT_STATUS_USE_CASE_TOKEN);
  const connector = container.get<SharePointSiteConnector>(SHAREPOINT_CONNECTOR_TOKEN);
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);

  /**
   * Mirrors the CLI: a composite site ID contains commas, anything else is a URL or hostname
   * and gets resolved through Graph first. Passing a URL straight through addresses a
   * non-existent site and returns an empty result instead of failing.
   */
  async function resolve_site_id(site: string): Promise<string> {
    if (site.includes(',')) return canonical_site_id(site);
    return (await connector.resolve_site({ tenant_id, site_url_or_id: site })).site_id;
  }

  return {
    tenant_id,
    container,
    quarantine,
    backup,
    verification,
    version_restore,
    save,
    catalog,
    deletion,
    prune,
    referenced_content,
    status,
    connector,
    stats,
    resolve_site_id,
  };
}
