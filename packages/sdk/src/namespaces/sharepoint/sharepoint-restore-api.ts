import type { SharePointApi, SharePointRestoreUseCase } from '@wisecom/atlas-types';
import { SHAREPOINT_RESTORE_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_required_operation_options } from '@/operation-inputs/operation-options';
import { adapt_version_restore_options } from '@/operation-inputs/version-restore-options';
import { split_target_tenant, with_restore_side } from '@/restore-target/target-tenant';
import { resolve_sharepoint_restore_target } from '@/restore-target/drive-restore-target';
import type { SharePointApiScope } from '@/namespaces/sharepoint/sharepoint-api-scope';

/** Builds the SharePointApi restore methods: `restore` and `restoreVersion`. */
export function build_sharepoint_restore_api(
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
      const adapted = adapt_version_restore_options(options, 'sharepoint.restoreVersion()');
      const site_id = await resolve_site_id(site_input);
      return camelize(
        await version_restore.restore_sharepoint_version(tenant_id, site_id, adapted),
      );
    },
  };
}
