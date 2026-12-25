import type { OneDriveApi, OneDriveRestoreUseCase } from '@wisecom/atlas-types';
import { ONEDRIVE_RESTORE_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_required_operation_options } from '@/operation-inputs/operation-options';
import { adapt_version_restore_options } from '@/operation-inputs/version-restore-options';
import { split_target_tenant, with_restore_side } from '@/restore-target/target-tenant';
import { resolve_onedrive_restore_target } from '@/restore-target/drive-restore-target';
import type { OneDriveApiScope } from '@/namespaces/onedrive/onedrive-api-scope';

/** Builds the OneDriveApi restore methods: `restore` and `restoreVersion`. */
export function build_onedrive_restore_api(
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
      const adapted = adapt_version_restore_options(options, 'onedrive.restoreVersion()');
      const owner_id = await resolve_owner_id(owner_input);
      return camelize(await version_restore.restore_onedrive_version(tenant_id, owner_id, adapted));
    },
  };
}
