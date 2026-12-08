import type { SharePointApi } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { with_camelized_outage_result } from '@/rejection-results/outage-partial-result';
import { with_camelized_completed_results } from '@/rejection-results/completed-results';
import { adapt_operation_options } from '@/operation-inputs/operation-options';
import type { SharePointApiScope } from '@/namespaces/sharepoint/sharepoint-api-scope';

/** Builds the SharePointApi backup methods: `backup` and `verify`. */
export function build_sharepoint_backup_api(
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
