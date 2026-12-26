import type { Container } from 'inversify';
import type { OutlookApi } from '@wisecom/atlas-types';
import { run_with_cost_tracking } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { camelize, snakeize } from '@wisecom/atlas-types/public/case-convert';
import {
  read_camelized_manifests,
  with_camelized_partial_result,
} from '@/rejection-results/partial-listing';
import { adapt_operation_options } from '@/operation-inputs/operation-options';
import { adapt_prune_options } from '@/operation-inputs/snapshot-prune-options';
import {
  resolve_outlook_api_scope,
  type OutlookApiScope,
} from '@/namespaces/outlook/outlook-api-scope';
import { build_outlook_backup_api } from '@/namespaces/outlook/outlook-backup-api';
import { build_outlook_restore_api } from '@/namespaces/outlook/outlook-restore-api';
import {
  refuse_blank_snapshot_message_ref,
  refuse_mailbox_message_ref,
} from '@/namespaces/outlook/outlook-message-ref-guard';
import { read_item_pages } from '@/namespaces/snapshot-item-pages';
import { build_quarantine_api } from '@/namespaces/quarantine-api';
import { build_referenced_content_api } from '@/namespaces/referenced-content-api';

/** Builds the OutlookApi sub-namespace from the DI container. */
export function create_outlook_api(tenant_id: string, container: Container): OutlookApi {
  const scope = resolve_outlook_api_scope(tenant_id, container);
  return {
    ...build_outlook_backup_api(scope),
    ...build_outlook_restore_api(scope),
    ...build_outlook_save_api(scope),
    ...build_outlook_catalog_api(scope),
    ...build_outlook_deletion_api(scope),
    ...build_outlook_status_api(scope),
    ...build_quarantine_api(scope),
    ...build_referenced_content_api(scope, 'outlook'),
  };
}

/** Builds the OutlookApi save methods: `save` and `saveMailbox`. */
function build_outlook_save_api(scope: OutlookApiScope): Pick<OutlookApi, 'save' | 'saveMailbox'> {
  const { tenant_id, save, resolve_stored_object_id } = scope;
  return {
    async save(snapshot_id, options) {
      refuse_blank_snapshot_message_ref(options);
      const [result, cost_result] = await run_with_cost_tracking(() =>
        save.save_snapshot(tenant_id, snapshot_id, adapt_operation_options(options)),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
    async saveMailbox(mailbox, options) {
      refuse_mailbox_message_ref(options);
      const [result, cost_result] = await run_with_cost_tracking(async () =>
        save.save_mailbox(
          tenant_id,
          await resolve_stored_object_id(mailbox),
          adapt_operation_options(options),
        ),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
  };
}

/** Builds the OutlookApi catalog methods, which read mailboxes and snapshots in storage. */
function build_outlook_catalog_api(
  scope: OutlookApiScope,
): Pick<
  OutlookApi,
  | 'listMailboxes'
  | 'listSnapshots'
  | 'listSnapshotSummaries'
  | 'listSnapshotItems'
  | 'getSnapshotDetail'
  | 'readMessage'
> {
  const { tenant_id, catalog, resolve_stored_object_id } = scope;
  return {
    async listMailboxes() {
      return camelize(await with_camelized_partial_result(() => catalog.list_mailboxes(tenant_id)));
    },
    async listSnapshots(mailbox) {
      const mailbox_id = await resolve_stored_object_id(mailbox);
      return read_camelized_manifests(() => catalog.list_snapshots(tenant_id, mailbox_id));
    },
    async listSnapshotSummaries(mailbox) {
      const mailbox_id = await resolve_stored_object_id(mailbox);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_snapshot_summaries(tenant_id, mailbox_id),
        ),
      );
    },
    listSnapshotItems(snapshot_id, options) {
      return read_item_pages(options, 'outlook.listSnapshotItems', (page_size) =>
        catalog.list_snapshot_items(tenant_id, snapshot_id, page_size),
      );
    },
    async getSnapshotDetail(snapshot_id) {
      return camelize(await catalog.get_snapshot_detail(tenant_id, snapshot_id));
    },
    async readMessage(snapshot_id, message_ref) {
      return camelize(await catalog.read_message(tenant_id, snapshot_id, message_ref));
    },
  };
}

/** Builds the OutlookApi deletion methods, including snapshot pruning and the tenant purge. */
function build_outlook_deletion_api(
  scope: OutlookApiScope,
): Pick<OutlookApi, 'deleteMailboxData' | 'deleteSnapshot' | 'pruneSnapshots' | 'purgeTenantData'> {
  const { tenant_id, deletion, tenant_purge, prune, resolve_object_id } = scope;
  return {
    async deleteMailboxData(mailbox) {
      const mailbox_id = await resolve_object_id(mailbox);
      return camelize(await deletion.delete_mailbox_data(tenant_id, mailbox_id));
    },
    async deleteSnapshot(snapshot_id) {
      return camelize(await deletion.delete_snapshot(tenant_id, snapshot_id));
    },
    async pruneSnapshots(mailbox, options) {
      const adapted = adapt_prune_options(options, 'outlook.pruneSnapshots');
      const mailbox_id = await resolve_object_id(mailbox);
      return camelize(await prune.prune_snapshots(tenant_id, mailbox_id, adapted));
    },
    async purgeTenantData() {
      return camelize(await tenant_purge.purge_tenant(tenant_id));
    },
  };
}

/** Builds the OutlookApi status methods: mailbox stats, live status and tenant discovery. */
function build_outlook_status_api(
  scope: OutlookApiScope,
): Pick<OutlookApi, 'getMailboxStats' | 'checkMailboxStatus' | 'listAvailableMailboxes'> {
  const { tenant_id, stats, status, discovery, resolve_object_id, resolve_stored_object_id } =
    scope;
  return {
    async getMailboxStats(mailbox) {
      const mailbox_id = await resolve_stored_object_id(mailbox);
      return camelize(await stats.get_mailbox_stats(tenant_id, mailbox_id));
    },
    async checkMailboxStatus(mailbox) {
      const [result, cost_result] = await run_with_cost_tracking(async () =>
        status.check_mailbox_status(tenant_id, await resolve_object_id(mailbox)),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
    async listAvailableMailboxes(options) {
      return camelize(await discovery.list_tenant_mailboxes(tenant_id, snakeize(options)));
    },
  };
}
