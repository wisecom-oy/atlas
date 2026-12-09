import type { OneDriveApi } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { with_camelized_outage_result } from '@/rejection-results/outage-partial-result';
import { adapt_operation_options } from '@/operation-inputs/operation-options';
import { resolve_owner_identity } from '@/operation-inputs/owner-resolution';
import type { OneDriveApiScope } from '@/namespaces/onedrive/onedrive-api-scope';

/** Builds the OneDriveApi backup methods: `backup` and `verify`. */
export function build_onedrive_backup_api(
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
