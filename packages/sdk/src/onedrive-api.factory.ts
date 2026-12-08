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

/** Builds the OneDriveApi sub-namespace from the DI container. */
export function create_onedrive_api(tenant_id: string, container: Container): OneDriveApi {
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

  const resolve_owner_id = (owner: string) => resolve_owner_object_id(identity, tenant_id, owner);
  const resolve_stored_owner_id = (owner: string) =>
    resolve_owner_object_id(identity, tenant_id, owner, 'stored_backups');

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
    async quarantine(storage_key) {
      return camelize(await quarantine.quarantine_unreadable_object(tenant_id, storage_key));
    },
  };
}
