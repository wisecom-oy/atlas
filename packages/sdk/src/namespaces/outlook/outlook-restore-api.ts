import type {
  OutlookApi,
  RestoreOptions,
  RestoreUseCase,
  UserIdentityResolver,
} from '@wisecom/atlas-types';
import { RESTORE_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { run_with_cost_tracking } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import type { OutlookRestoreOptions } from '@wisecom/atlas-types/ports/outlook/api.port';
import { adapt_operation_options } from '@/operation-inputs/operation-options';
import type { OutlookApiScope } from '@/namespaces/outlook/outlook-api-scope';
import {
  refuse_blank_snapshot_message_ref,
  refuse_mailbox_message_ref,
} from '@/namespaces/outlook/outlook-message-ref-guard';
import { resolve_target_owner_id } from '@/restore-target/restore-target-lookup';
import { split_target_tenant, with_restore_side } from '@/restore-target/target-tenant';

/** Builds the OutlookApi restore methods: `restore` and `restoreMailbox`. */
export function build_outlook_restore_api(
  scope: OutlookApiScope,
): Pick<OutlookApi, 'restore' | 'restoreMailbox'> {
  const { tenant_id, container, resolve_object_id } = scope;
  // An email target is resolved to its object id, so the restore is throttled under the same
  // owner id as that mailbox's backups. A cross-tenant target resolves in its own tenant.
  const adapt_restore_options = async (
    options: Omit<OutlookRestoreOptions, 'targetTenant'> | undefined,
    target_identity: UserIdentityResolver,
  ) => {
    const adapted = adapt_operation_options(options);
    // Already cancelled: the service returns its interrupted result without touching Graph.
    if (adapted?.target_mailbox === undefined || adapted.should_interrupt?.() === true) {
      return adapted;
    }
    const target_mailbox = await resolve_target_owner_id(
      target_identity,
      tenant_id,
      adapted.target_mailbox,
      'mailbox',
    );
    return { ...adapted, target_mailbox };
  };
  const run_restore = <T>(
    options: OutlookRestoreOptions | undefined,
    method: string,
    run: (use_case: RestoreUseCase, adapted: RestoreOptions | undefined) => Promise<T>,
  ): Promise<T> => {
    const [target_tenant, own] = split_target_tenant(options);
    return with_restore_side(container, target_tenant, own?.targetMailbox, method, async (side) =>
      run(
        side.container.get<RestoreUseCase>(RESTORE_USE_CASE_TOKEN),
        await adapt_restore_options(own, side.target_identity),
      ),
    );
  };

  return {
    async restore(snapshot_id, options) {
      refuse_blank_snapshot_message_ref(options);
      const [result, cost_result] = await run_with_cost_tracking(() =>
        run_restore(options, 'outlook.restore()', (use_case, adapted) =>
          use_case.restore_snapshot(tenant_id, snapshot_id, adapted),
        ),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
    async restoreMailbox(mailbox, options) {
      refuse_mailbox_message_ref(options);
      const [result, cost_result] = await run_with_cost_tracking(() =>
        run_restore(options, 'outlook.restoreMailbox()', async (use_case, adapted) =>
          use_case.restore_mailbox(tenant_id, await resolve_object_id(mailbox), adapted),
        ),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
  };
}
