import type { Container } from 'inversify';
import type { QuarantineUseCase } from '@wisecom/atlas-types';
import { ONEDRIVE_QUARANTINE_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { with_camelized_partial_result } from '@/partial-listing';
import { with_camelized_outage_result } from '@/outage-partial-result';
import type {
  OneDriveApi,
  OneDriveBackupUseCase,
  OneDriveVerificationUseCase,
  OneDriveCatalogUseCase,
  OneDriveRestoreUseCase,
  OneDriveVersionRestoreUseCase,
  OneDriveSaveUseCase,
  OneDriveDeletionUseCase,
  SnapshotPruneUseCase,
  OneDriveStatusUseCase,
  UserIdentityResolver,
  StatsUseCase,
} from '@wisecom/atlas-types';
import {
  ONEDRIVE_BACKUP_USE_CASE_TOKEN,
  ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  ONEDRIVE_CATALOG_USE_CASE_TOKEN,
  ONEDRIVE_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_SAVE_USE_CASE_TOKEN,
  ONEDRIVE_DELETION_USE_CASE_TOKEN,
  ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  ONEDRIVE_STATUS_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  STATS_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_operation_options, adapt_required_operation_options } from '@/operation-options';
import { resolve_owner_identity, resolve_owner_object_id } from '@/owner-resolution';
import { split_target_tenant, with_restore_side } from '@/target-tenant';
import { adapt_prune_options } from '@/snapshot-prune-options';
import { resolve_onedrive_restore_target } from '@/drive-restore-target';
import { build_quarantine_api } from '@/quarantine-api';

/** What the OneDriveApi capability builders read: the tenant, its container and use cases. */
interface OneDriveApiScope {
  readonly tenant_id: string;
  /** Resolves the restore side's container for each restore call. */
  readonly container: Container;
  readonly quarantine: QuarantineUseCase;
  readonly backup: OneDriveBackupUseCase;
  readonly verification: OneDriveVerificationUseCase;
  readonly catalog: OneDriveCatalogUseCase;
  readonly version_restore: OneDriveVersionRestoreUseCase;
  readonly save: OneDriveSaveUseCase;
  readonly deletion: OneDriveDeletionUseCase;
  readonly prune: SnapshotPruneUseCase;
  readonly status: OneDriveStatusUseCase;
  readonly stats: StatsUseCase;
  readonly identity: UserIdentityResolver;
  /** Resolves an owner address to its Entra object id through Microsoft 365. */
  readonly resolve_owner_id: (owner: string) => Promise<string>;
  /** Resolves an owner address for a method that only reads backups already in storage. */
  readonly resolve_stored_owner_id: (owner: string) => Promise<string>;
}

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
  };
}

/** Resolves the OneDrive use cases from the container and binds the owner id resolvers. */
function resolve_onedrive_api_scope(tenant_id: string, container: Container): OneDriveApiScope {
  const quarantine = container.get<QuarantineUseCase>(ONEDRIVE_QUARANTINE_USE_CASE_TOKEN);
  const backup = container.get<OneDriveBackupUseCase>(ONEDRIVE_BACKUP_USE_CASE_TOKEN);
  const verification = container.get<OneDriveVerificationUseCase>(
    ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  );
  const catalog = container.get<OneDriveCatalogUseCase>(ONEDRIVE_CATALOG_USE_CASE_TOKEN);
  const version_restore = container.get<OneDriveVersionRestoreUseCase>(
    ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  );
  const save = container.get<OneDriveSaveUseCase>(ONEDRIVE_SAVE_USE_CASE_TOKEN);
  const deletion = container.get<OneDriveDeletionUseCase>(ONEDRIVE_DELETION_USE_CASE_TOKEN);
  const prune = container.get<SnapshotPruneUseCase>(ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN);
  const status = container.get<OneDriveStatusUseCase>(ONEDRIVE_STATUS_USE_CASE_TOKEN);
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);

  const identity = container.get<UserIdentityResolver>(USER_IDENTITY_RESOLVER_TOKEN);

  return {
    tenant_id,
    container,
    quarantine,
    backup,
    verification,
    catalog,
    version_restore,
    save,
    deletion,
    prune,
    status,
    stats,
    identity,
    resolve_owner_id: (owner) => resolve_owner_object_id(identity, tenant_id, owner),
    resolve_stored_owner_id: (owner) =>
      resolve_owner_object_id(identity, tenant_id, owner, 'stored_backups'),
  };
}

/** Builds the OneDriveApi backup methods: `backup` and `verify`. */
function build_onedrive_backup_api(
  scope: OneDriveApiScope,
): Pick<OneDriveApi, 'backup' | 'verify'> {
  const { tenant_id, backup, verification, identity, resolve_stored_owner_id } = scope;
  return {
    async backup(owner_input, options) {
      const resolved = await resolve_owner_identity(identity, tenant_id, owner_input);
      const adapted = adapt_operation_options(options);
      // Forward the resolved identity so the registry learns the email, as the CLI does.
      return camelize(
        await with_camelized_outage_result(() =>
          backup.backup_onedrive(tenant_id, resolved?.object_id ?? owner_input, {
            ...adapted,
            ...(resolved && adapted?.owner_email === undefined
              ? { owner_email: resolved.email, owner_display_name: resolved.display_name }
              : {}),
          }),
        ),
      );
    },
    async verify(owner_input, snapshot_id, options) {
      const owner_id = await resolve_stored_owner_id(owner_input);
      const adapted = adapt_operation_options(options);
      return camelize(
        adapted === undefined
          ? await verification.verify_onedrive_snapshot(tenant_id, owner_id, snapshot_id)
          : await verification.verify_onedrive_snapshot(tenant_id, owner_id, snapshot_id, adapted),
      );
    },
  };
}

/** Builds the OneDriveApi restore methods: `restore` and `restoreVersion`. */
function build_onedrive_restore_api(
  scope: OneDriveApiScope,
): Pick<OneDriveApi, 'restore' | 'restoreVersion'> {
  const { tenant_id, container, version_restore, resolve_owner_id } = scope;
  return {
    async restore(owner_input, options) {
      const owner_id = await resolve_owner_id(owner_input);
      const [target_tenant, own] = split_target_tenant(options);
      const adapted = adapt_required_operation_options(own, 'onedrive.restore()');
      return camelize(
        await with_restore_side(
          container,
          target_tenant,
          own?.targetOwnerId,
          'onedrive.restore()',
          async (side) => {
            const use_case = side.container.get<OneDriveRestoreUseCase>(
              ONEDRIVE_RESTORE_USE_CASE_TOKEN,
            );
            const resolved = await resolve_onedrive_restore_target(side, tenant_id, adapted);
            return use_case.restore_onedrive(tenant_id, owner_id, resolved);
          },
        ),
      );
    },
    async restoreVersion(owner_input, options) {
      const owner_id = await resolve_owner_id(owner_input);
      return camelize(
        await version_restore.restore_onedrive_version(
          tenant_id,
          owner_id,
          adapt_required_operation_options(options, 'onedrive.restoreVersion()'),
        ),
      );
    },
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
  'listSnapshots' | 'listSnapshotSummaries' | 'listFileVersions' | 'listPermissions'
> {
  const { tenant_id, catalog, resolve_stored_owner_id } = scope;
  return {
    async listSnapshots(owner_input) {
      const resolved_id = await resolve_stored_owner_id(owner_input);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_onedrive_snapshots(tenant_id, resolved_id),
        ),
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
