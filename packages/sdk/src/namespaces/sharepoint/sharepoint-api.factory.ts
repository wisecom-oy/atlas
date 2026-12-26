import type { Container } from 'inversify';
import type { SharePointApi } from '@wisecom/atlas-types';
import { canonical_site_id } from '@wisecom/atlas-types/domain/sharepoint/site-id';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import {
  read_camelized_manifests,
  with_camelized_partial_result,
} from '@/rejection-results/partial-listing';
import { adapt_required_operation_options } from '@/operation-inputs/operation-options';
import { adapt_prune_options } from '@/operation-inputs/snapshot-prune-options';
import {
  resolve_sharepoint_api_scope,
  type SharePointApiScope,
} from '@/namespaces/sharepoint/sharepoint-api-scope';
import { build_sharepoint_backup_api } from '@/namespaces/sharepoint/sharepoint-backup-api';
import { build_sharepoint_restore_api } from '@/namespaces/sharepoint/sharepoint-restore-api';
import { read_item_pages } from '@/namespaces/snapshot-item-pages';
import { build_quarantine_api } from '@/namespaces/quarantine-api';
import { build_referenced_content_api } from '@/namespaces/referenced-content-api';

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
    ...build_referenced_content_api(scope, 'sharepoint', canonical_site_id),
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
  | 'listSnapshotItems'
  | 'listFileVersions'
  | 'listPermissions'
  | 'listSites'
  | 'resolveSite'
> {
  const { tenant_id, catalog, connector, resolve_site_id } = scope;
  return {
    async listSnapshots(site_input) {
      const resolved_id = await resolve_site_id(site_input);
      return read_camelized_manifests(() =>
        catalog.list_sharepoint_snapshots(tenant_id, resolved_id),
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
    listSnapshotItems(site_input, snapshot_id, options) {
      return read_item_pages(options, 'sharepoint.listSnapshotItems', async (page_size) => {
        const site_id = await resolve_site_id(site_input);
        return catalog.list_sharepoint_snapshot_items(tenant_id, site_id, snapshot_id, page_size);
      });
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
      return camelize(await connector.resolve_site({ tenant_id, site_url_or_id: url_or_id }));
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
