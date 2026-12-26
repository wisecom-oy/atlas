import type { OutlookApi, ResolvedUserIdentity } from '@wisecom/atlas-types';
import { ConfigError } from '@wisecom/atlas-types';
import { refuse_empty_folder_filter } from '@wisecom/atlas-outlook';
import { run_with_cost_tracking } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { build_object_lock_policy } from '@wisecom/atlas-core/services/shared/object-lock/object-lock-policy';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import type { OutlookBackupOptions } from '@wisecom/atlas-types/ports/outlook/api.port';
import type { SyncOptions } from '@wisecom/atlas-types/ports/backup/use-case.port';
import { with_camelized_outage_result } from '@/rejection-results/outage-partial-result';
import { adapt_operation_options } from '@/operation-inputs/operation-options';
import { resolve_owner_identity } from '@/operation-inputs/owner-resolution';
import type { OutlookApiScope } from '@/namespaces/outlook/outlook-api-scope';

/** Builds the OutlookApi backup methods: `backup` and `verify`. */
export function build_outlook_backup_api(
  scope: OutlookApiScope,
): Pick<OutlookApi, 'backup' | 'verify'> {
  const { tenant_id, backup, verification, identity } = scope;
  return {
    async backup(mailbox, options) {
      assert_page_size(options?.pageSize);
      // The service refuses it too, but only after an email argument was looked up through Graph.
      refuse_empty_folder_filter(options?.folderFilter);
      // Resolution is a Graph call too, so it runs inside the tracked scope and counts in graphCost.
      const [result, cost_result] = await with_camelized_outage_result(() =>
        run_with_cost_tracking(async () => {
          const resolved = await resolve_owner_identity(identity, tenant_id, mailbox);
          const sync_options = with_resolved_identity(adapt_backup_options(options), resolved);
          return backup.sync_mailbox(tenant_id, resolved?.object_id ?? mailbox, sync_options);
        }),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
    async verify(snapshot_id, options) {
      return camelize(
        await verification.verify_snapshot_integrity(
          tenant_id,
          snapshot_id,
          adapt_operation_options(options),
        ),
      );
    },
  };
}

/** Forwards the resolved address as display metadata unless the caller already supplied one. */
function with_resolved_identity(
  adapted: SyncOptions | undefined,
  resolved: ResolvedUserIdentity | undefined,
): SyncOptions | undefined {
  if (!resolved || adapted?.owner_email !== undefined) return adapted;
  return { ...adapted, owner_email: resolved.email, owner_display_name: resolved.display_name };
}

/**
 * Adapts backup options, derives the Object Lock policy, and maps `hardStopSignal` to the
 * internal `should_force_stop` hook, the escalation the CLI wires to a second Ctrl+C.
 */
function adapt_backup_options(options?: OutlookBackupOptions): SyncOptions | undefined {
  if (!options) return undefined;
  const { hardStopSignal: hard_stop, ...rest } = options;
  const adapted = derive_object_lock_policy(adapt_operation_options(rest));
  if (!hard_stop) return adapted;
  return { ...adapted, should_force_stop: () => hard_stop.aborted };
}

/** Microsoft Graph's mail delta page size. The CLI clamps `--page-size` to the same range. */
const PAGE_SIZE_RANGE = { min: 1, max: 100 };

/**
 * Refuses a `pageSize` Graph would not take, before any Graph call. The CLI clamps instead; an
 * SDK caller gets told, because a silently changed page size hides a bug in the caller.
 */
function assert_page_size(page_size: unknown): void {
  if (page_size === undefined) return;
  const { min, max } = PAGE_SIZE_RANGE;
  if (
    typeof page_size === 'number' &&
    Number.isInteger(page_size) &&
    page_size >= min &&
    page_size <= max
  ) {
    return;
  }
  throw new ConfigError(
    `outlook.backup() requires pageSize to be a whole number from ${min} to ${max}, ` +
      `got ${String(page_size)}`,
  );
}

/**
 * Derives `object_lock_policy` from `object_lock_request` when the caller supplied only the
 * request, so SDK and CLI agree on `retain_until`. A caller-supplied policy is kept as is.
 */
function derive_object_lock_policy(adapted?: SyncOptions): SyncOptions | undefined {
  if (!adapted?.object_lock_request || adapted.object_lock_policy) return adapted;
  return {
    ...adapted,
    object_lock_policy: build_object_lock_policy({
      retention_days: adapted.object_lock_request.retention_days,
      lock_mode: adapted.object_lock_request.mode,
    }),
  };
}
