import type { Container } from 'inversify';
import type { OneDriveApi } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import {
  read_camelized_manifests,
  with_camelized_partial_result,
} from '@/rejection-results/partial-listing';
import { adapt_required_operation_options } from '@/operation-inputs/operation-options';
import { adapt_prune_options } from '@/operation-inputs/snapshot-prune-options';
import {
  resolve_onedrive_api_scope,
  type OneDriveApiScope,
} from '@/namespaces/onedrive/onedrive-api-scope';
import { build_onedrive_backup_api } from '@/namespaces/onedrive/onedrive-backup-api';
import { build_onedrive_restore_api } from '@/namespaces/onedrive/onedrive-restore-api';
import { read_item_pages } from '@/namespaces/snapshot-item-pages';
import { build_quarantine_api } from '@/namespaces/quarantine-api';
import { build_referenced_content_api } from '@/namespaces/referenced-content-api';

/** Builds the OneDriveApi sub-namespace from the DI container. */
export function create_onedrive_api(tenant_id: string, container: Container): OneDriveApi {
  const scope = resolve_onedrive_api_scope(tenant_id, container);
  return {
    ...build_onedrive_backup_api(scope),
    ...build_onedrive_restore_api(scope),
    ...build_onedrive_save_api(scope),
    ...build_onedrive_catalog_api(scope),
    ...build_onedrive_deletion_api(scope),
    ...build_onedrive_status_api(scope),
    ...build_quarantine_api(scope),
    ...build_referenced_content_api(scope, 'onedrive'),
  };
}

/** Builds the OneDriveApi `save` method, which exports a snapshot to an archive. */
function build_onedrive_save_api(scope: OneDriveApiScope): Pick<OneDriveApi, 'save'> {
  const { tenant_id, save, resolve_stored_owner_id } = scope;
  return {
    async save(owner_input, options) {
      const owner_id = await resolve_stored_owner_id(owner_input);
      return camelize(
        await save.save_snapshot(
          tenant_id,
          owner_id,
          adapt_required_operation_options(options, 'onedrive.save()'),
        ),
      );
    },
  };
}

/** Builds the OneDriveApi catalog methods, which read snapshots, versions and permissions. */
function build_onedrive_catalog_api(
  scope: OneDriveApiScope,
): Pick<
  OneDriveApi,
  | 'listSnapshots'
  | 'listSnapshotSummaries'
  | 'listSnapshotItems'
  | 'listFileVersions'
  | 'listPermissions'
> {
  const { tenant_id, catalog, resolve_stored_owner_id } = scope;
  return {
    async listSnapshots(owner_input) {
      const resolved_id = await resolve_stored_owner_id(owner_input);
      return read_camelized_manifests(() =>
        catalog.list_onedrive_snapshots(tenant_id, resolved_id),
      );
    },
    async listSnapshotSummaries(owner_input) {
      const resolved_id = await resolve_stored_owner_id(owner_input);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_onedrive_snapshot_summaries(tenant_id, resolved_id),
        ),
      );
    },
    listSnapshotItems(owner_input, snapshot_id, options) {
      return read_item_pages(options, 'onedrive.listSnapshotItems', async (page_size) => {
        const owner_id = await resolve_stored_owner_id(owner_input);
        return catalog.list_onedrive_snapshot_items(tenant_id, owner_id, snapshot_id, page_size);
      });
    },
    async listFileVersions(owner_input, file_ref) {
      const owner_id = await resolve_stored_owner_id(owner_input);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_onedrive_file_versions(tenant_id, owner_id, file_ref),
        ),
      );
    },
    async listPermissions(owner_input, snapshot_id) {
      const owner_id = await resolve_stored_owner_id(owner_input);
      return camelize(await catalog.list_onedrive_permissions(tenant_id, owner_id, snapshot_id));
    },
  };
}

/** Builds the OneDriveApi deletion methods, including snapshot pruning. */
function build_onedrive_deletion_api(
  scope: OneDriveApiScope,
): Pick<OneDriveApi, 'deleteOwnerData' | 'deleteSnapshot' | 'pruneSnapshots'> {
  const { tenant_id, deletion, prune, resolve_owner_id } = scope;
  return {
    async deleteOwnerData(owner_input) {
      return camelize(
        await deletion.delete_owner_data(tenant_id, await resolve_owner_id(owner_input)),
      );
    },
    async deleteSnapshot(owner_input, snapshot_id) {
      const owner_id = await resolve_owner_id(owner_input);
      return camelize(await deletion.delete_snapshot(tenant_id, owner_id, snapshot_id));
    },
    async pruneSnapshots(owner_input, options) {
      const adapted = adapt_prune_options(options, 'onedrive.pruneSnapshots');
      const owner_id = await resolve_owner_id(owner_input);
      return camelize(await prune.prune_snapshots(tenant_id, owner_id, adapted));
    },
  };
}

/** Builds the OneDriveApi status methods: `checkStatus` and `getStats`. */
function build_onedrive_status_api(
  scope: OneDriveApiScope,
): Pick<OneDriveApi, 'checkStatus' | 'getStats'> {
  const { tenant_id, status, stats, resolve_owner_id, resolve_stored_owner_id } = scope;
  return {
    async checkStatus(owner_input) {
      return camelize(
        await status.check_onedrive_status(tenant_id, await resolve_owner_id(owner_input)),
      );
    },
    async getStats(owner_input) {
      const owner_id =
        owner_input === undefined ? undefined : await resolve_stored_owner_id(owner_input);
      return camelize(await stats.get_onedrive_stats(tenant_id, owner_id));
    },
  };
}
