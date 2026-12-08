import type { Container } from 'inversify';
import type { QuarantineUseCase } from '@wisecom/atlas-types';
import { SHAREPOINT_QUARANTINE_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { with_camelized_partial_result } from '@/partial-listing';
import { with_camelized_outage_result } from '@/outage-partial-result';
import { with_camelized_completed_results } from '@/completed-results';
import type {
  SharePointApi,
  SharePointSiteTreeBackupUseCase,
  SharePointCatalogUseCase,
  SharePointRestoreUseCase,
  SharePointVersionRestoreUseCase,
  SharePointSaveUseCase,
  SharePointVerificationUseCase,
  SharePointDeletionUseCase,
  SnapshotPruneUseCase,
  SharePointStatusUseCase,
  SharePointSiteConnector,
  StatsUseCase,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN,
  SHAREPOINT_CATALOG_USE_CASE_TOKEN,
  SHAREPOINT_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_SAVE_USE_CASE_TOKEN,
  SHAREPOINT_VERIFICATION_USE_CASE_TOKEN,
  SHAREPOINT_DELETION_USE_CASE_TOKEN,
  SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  SHAREPOINT_STATUS_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  STATS_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_operation_options, adapt_required_operation_options } from '@/operation-options';
import { canonical_site_id } from '@wisecom/atlas-types/domain/sharepoint/site-id';
import { split_target_tenant, with_restore_side } from '@/target-tenant';
import { adapt_prune_options } from '@/snapshot-prune-options';
import { resolve_sharepoint_restore_target } from '@/drive-restore-target';
import { build_quarantine_api } from '@/quarantine-api';

/** What the SharePointApi capability builders read: the tenant, its container and use cases. */
interface SharePointApiScope {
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
  readonly status: SharePointStatusUseCase;
  readonly connector: SharePointSiteConnector;
  readonly stats: StatsUseCase;
  /** Resolves a site URL, hostname or composite id to its canonical composite site id. */
  readonly resolve_site_id: (site: string) => Promise<string>;
}

/** Builds the SharePointApi sub-namespace from the DI container. */
export function create_sharepoint_api(tenant_id: string, container: Container): SharePointApi {
  const scope = resolve_sharepoint_api_scope(tenant_id, container);
  return {
    ...build_sharepoint_backup_api(scope),
    ...build_sharepoint_restore_api(scope),
    ...build_sharepoint_save_api(scope),
    ...build_sharepoint_catalog_api(scope),
    ...build_sharepoint_deletion_api(scope),
    ...build_sharepoint_status_api(scope),
    ...build_quarantine_api(scope),
  };
}

/** Resolves the SharePoint use cases from the container and binds the site id resolver. */
function resolve_sharepoint_api_scope(tenant_id: string, container: Container): SharePointApiScope {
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
    return (await connector.resolve_site(tenant_id, site)).site_id;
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
    status,
    connector,
    stats,
    resolve_site_id,
  };
}

/** Builds the SharePointApi backup methods: `backup` and `verify`. */
function build_sharepoint_backup_api(
  scope: SharePointApiScope,
): Pick<SharePointApi, 'backup' | 'verify'> {
  const { tenant_id, backup, verification, resolve_site_id } = scope;
  return {
    async backup(site_input, options) {
      const site_id = await resolve_site_id(site_input);
      return camelize(
        await with_camelized_completed_results(() =>
          with_camelized_outage_result(() =>
            backup.backup_site_tree(tenant_id, site_id, adapt_operation_options(options)),
          ),
        ),
      );
    },
    async verify(site_input, snapshot_id, options) {
      const site_id = await resolve_site_id(site_input);
      const adapted = adapt_operation_options(options);
      return camelize(
        adapted === undefined
          ? await verification.verify_sharepoint_snapshot(tenant_id, site_id, snapshot_id)
          : await verification.verify_sharepoint_snapshot(tenant_id, site_id, snapshot_id, adapted),
      );
    },
  };
}

/** Builds the SharePointApi restore methods: `restore` and `restoreVersion`. */
function build_sharepoint_restore_api(
  scope: SharePointApiScope,
): Pick<SharePointApi, 'restore' | 'restoreVersion'> {
  const { tenant_id, container, version_restore, resolve_site_id } = scope;
  return {
    async restore(site_input, options) {
      const site_id = await resolve_site_id(site_input);
      const [target_tenant, own] = split_target_tenant(options);
      const adapted = adapt_required_operation_options(own, 'sharepoint.restore()');
      return camelize(
        await with_restore_side(
          container,
          target_tenant,
          own?.targetSiteId,
          'sharepoint.restore()',
          async (side) => {
            const use_case = side.container.get<SharePointRestoreUseCase>(
              SHAREPOINT_RESTORE_USE_CASE_TOKEN,
            );
            const resolved = await resolve_sharepoint_restore_target(side, tenant_id, adapted);
            return use_case.restore_sharepoint(tenant_id, site_id, resolved);
          },
        ),
      );
    },
    async restoreVersion(site_input, options) {
      const site_id = await resolve_site_id(site_input);
      return camelize(
        await version_restore.restore_sharepoint_version(
          tenant_id,
          site_id,
          adapt_required_operation_options(options, 'sharepoint.restoreVersion()'),
        ),
      );
    },
  };
}

/** Builds the SharePointApi `save` method, which exports a snapshot to an archive. */
function build_sharepoint_save_api(scope: SharePointApiScope): Pick<SharePointApi, 'save'> {
  const { tenant_id, save, resolve_site_id } = scope;
  return {
    async save(site_input, options) {
      const site_id = await resolve_site_id(site_input);
      return camelize(
        await save.save_snapshot(
          tenant_id,
          site_id,
          adapt_required_operation_options(options, 'sharepoint.save()'),
        ),
      );
    },
  };
}

/** Builds the SharePointApi catalog methods, which read snapshots and list the tenant's sites. */
function build_sharepoint_catalog_api(
  scope: SharePointApiScope,
): Pick<
  SharePointApi,
  | 'listSnapshots'
  | 'listSnapshotSummaries'
  | 'listFileVersions'
  | 'listPermissions'
  | 'listSites'
  | 'resolveSite'
> {
  const { tenant_id, catalog, connector, resolve_site_id } = scope;
  return {
    async listSnapshots(site_input) {
      const resolved_id = await resolve_site_id(site_input);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_sharepoint_snapshots(tenant_id, resolved_id),
        ),
      );
    },
    async listSnapshotSummaries(site_input) {
      const resolved_id = await resolve_site_id(site_input);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_sharepoint_snapshot_summaries(tenant_id, resolved_id),
        ),
      );
    },
    async listFileVersions(site_input, file_ref) {
      const site_id = await resolve_site_id(site_input);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_sharepoint_file_versions(tenant_id, site_id, file_ref),
        ),
      );
    },
    async listPermissions(site_input, snapshot_id) {
      const site_id = await resolve_site_id(site_input);
      return camelize(await catalog.list_sharepoint_permissions(tenant_id, site_id, snapshot_id));
    },
    async listSites() {
      return camelize(await connector.list_sites(tenant_id));
    },
    async resolveSite(url_or_id) {
      return camelize(await connector.resolve_site(tenant_id, url_or_id));
    },
  };
}

/** Builds the SharePointApi deletion methods, including snapshot pruning. */
function build_sharepoint_deletion_api(
  scope: SharePointApiScope,
): Pick<SharePointApi, 'deleteSiteData' | 'deleteSnapshot' | 'pruneSnapshots'> {
  const { tenant_id, deletion, prune, resolve_site_id } = scope;
  return {
    async deleteSiteData(site_input) {
      return camelize(
        await deletion.delete_site_data(tenant_id, await resolve_site_id(site_input)),
      );
    },
    async deleteSnapshot(site_input, snapshot_id) {
      const site_id = await resolve_site_id(site_input);
      return camelize(await deletion.delete_snapshot(tenant_id, site_id, snapshot_id));
    },
    async pruneSnapshots(site_input, options) {
      const adapted = adapt_prune_options(options, 'sharepoint.pruneSnapshots');
      const site_id = await resolve_site_id(site_input);
      return camelize(await prune.prune_snapshots(tenant_id, site_id, adapted));
    },
  };
}

/** Builds the SharePointApi status methods: `checkStatus` and `getStats`. */
function build_sharepoint_status_api(
  scope: SharePointApiScope,
): Pick<SharePointApi, 'checkStatus' | 'getStats'> {
  const { tenant_id, status, stats, resolve_site_id } = scope;
  return {
    async checkStatus(site_input) {
      return camelize(
        await status.check_sharepoint_status(tenant_id, await resolve_site_id(site_input)),
      );
    },
    async getStats(site_input) {
      const site_id = site_input === undefined ? undefined : await resolve_site_id(site_input);
      return camelize(await stats.get_sharepoint_stats(tenant_id, site_id));
    },
  };
}
