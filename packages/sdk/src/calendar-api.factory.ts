import type { Container } from 'inversify';
import type { QuarantineUseCase, SnapshotPruneUseCase } from '@wisecom/atlas-types';
import {
  CALENDAR_QUARANTINE_USE_CASE_TOKEN,
  CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { with_camelized_partial_result } from '@/partial-listing';
import { with_camelized_outage_result } from '@/outage-partial-result';
import type {
  CalendarApi,
  CalendarBackupUseCase,
  CalendarCatalogUseCase,
  CalendarDeletionUseCase,
  CalendarRestoreUseCase,
  CalendarSaveUseCase,
  CalendarSdkRestoreOptions,
  CalendarVerificationUseCase,
  UserIdentityResolver,
} from '@wisecom/atlas-types';
import {
  CALENDAR_BACKUP_USE_CASE_TOKEN,
  CALENDAR_CATALOG_USE_CASE_TOKEN,
  CALENDAR_DELETION_USE_CASE_TOKEN,
  CALENDAR_RESTORE_USE_CASE_TOKEN,
  CALENDAR_SAVE_USE_CASE_TOKEN,
  CALENDAR_VERIFICATION_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_operation_options, adapt_required_operation_options } from '@/operation-options';
import { adapt_prune_options } from '@/snapshot-prune-options';
import { resolve_target_owner_id } from '@/restore-target-lookup';
import { resolve_owner_object_id } from '@/owner-resolution';
import { split_target_tenant, with_restore_side } from '@/target-tenant';

/** Builds the CalendarApi sub-namespace from the DI container. */
export function create_calendar_api(tenant_id: string, container: Container): CalendarApi {
  const quarantine = container.get<QuarantineUseCase>(CALENDAR_QUARANTINE_USE_CASE_TOKEN);
  const backup = container.get<CalendarBackupUseCase>(CALENDAR_BACKUP_USE_CASE_TOKEN);
  const catalog = container.get<CalendarCatalogUseCase>(CALENDAR_CATALOG_USE_CASE_TOKEN);
  const verification = container.get<CalendarVerificationUseCase>(
    CALENDAR_VERIFICATION_USE_CASE_TOKEN,
  );
  const deletion = container.get<CalendarDeletionUseCase>(CALENDAR_DELETION_USE_CASE_TOKEN);
  const prune = container.get<SnapshotPruneUseCase>(CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN);
  const save = container.get<CalendarSaveUseCase>(CALENDAR_SAVE_USE_CASE_TOKEN);
  const identity = container.get<UserIdentityResolver>(USER_IDENTITY_RESOLVER_TOKEN);

  const resolve_mailbox_id = (mailbox: string) =>
    resolve_owner_object_id(identity, tenant_id, mailbox);
  const resolve_stored_mailbox_id = (mailbox: string) =>
    resolve_owner_object_id(identity, tenant_id, mailbox, 'stored_backups');

  // An email target is resolved to its object id, the key that mailbox's backups use. A
  // cross-tenant target resolves in its own tenant.
  const adapt_restore_options = async (
    options: Omit<CalendarSdkRestoreOptions, 'targetTenant'> | undefined,
    target_identity: UserIdentityResolver,
  ) => {
    const adapted = adapt_operation_options(options);
    if (adapted === undefined) throw new Error('restore options are required');
    // Already cancelled: the service returns its interrupted result without touching Graph.
    if (adapted.target_mailbox_id === undefined || adapted.should_interrupt?.() === true) {
      return adapted;
    }
    const target_mailbox_id = await resolve_target_owner_id(
      target_identity,
      tenant_id,
      adapted.target_mailbox_id,
      'mailbox',
    );
    return { ...adapted, target_mailbox_id };
  };

  return {
    async backup(mailbox, options) {
      const mailbox_id = await resolve_mailbox_id(mailbox);
      return camelize(
        await with_camelized_outage_result(() =>
          backup.backup_calendar(tenant_id, mailbox_id, adapt_operation_options(options)),
        ),
      );
    },
    async restore(mailbox, options) {
      const mailbox_id = await resolve_mailbox_id(mailbox);
      const [target_tenant, own] = split_target_tenant(options);
      const target = own?.targetMailboxId;
      return camelize(
        await with_restore_side(
          container,
          target_tenant,
          target,
          'calendar.restore()',
          async (side) => {
            const use_case = side.container.get<CalendarRestoreUseCase>(
              CALENDAR_RESTORE_USE_CASE_TOKEN,
            );
            const adapted = await adapt_restore_options(own, side.target_identity);
            return use_case.restore_calendar(tenant_id, mailbox_id, adapted);
          },
        ),
      );
    },
    async verify(mailbox, snapshot_id, options) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await verification.verify_calendar_snapshot(
          tenant_id,
          mailbox_id,
          snapshot_id,
          adapt_operation_options(options),
        ),
      );
    },
    async listSnapshots(mailbox) {
      const resolved_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_calendar_snapshots(tenant_id, resolved_id),
        ),
      );
    },
    async getSnapshot(mailbox, snapshot_id) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await catalog.get_calendar_snapshot(tenant_id, mailbox_id, snapshot_id));
    },
    async listSnapshotSummaries(mailbox) {
      const resolved_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_calendar_snapshot_summaries(tenant_id, resolved_id),
        ),
      );
    },
    async deleteMailboxData(mailbox) {
      return camelize(
        await deletion.delete_mailbox_data(tenant_id, await resolve_mailbox_id(mailbox)),
      );
    },
    async deleteSnapshot(mailbox, snapshot_id) {
      const mailbox_id = await resolve_mailbox_id(mailbox);
      return camelize(await deletion.delete_snapshot(tenant_id, mailbox_id, snapshot_id));
    },
    async readEvent(mailbox, snapshot_id, event_id) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await catalog.read_event(tenant_id, mailbox_id, snapshot_id, event_id));
    },
    async readEventAttachment(mailbox, snapshot_id, event_id, attachment_id) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await catalog.read_event_attachment(
          tenant_id,
          mailbox_id,
          snapshot_id,
          event_id,
          attachment_id,
        ),
      );
    },
    async save(mailbox, options) {
      // Checked before the mailbox lookup, so a call without a snapshot fails at the boundary.
      const adapted = adapt_required_operation_options(options, 'calendar.save()');
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await save.save_snapshot(tenant_id, mailbox_id, adapted));
    },
    async pruneSnapshots(mailbox, options) {
      const adapted = adapt_prune_options(options, 'calendar.pruneSnapshots');
      const mailbox_id = await resolve_mailbox_id(mailbox);
      return camelize(await prune.prune_snapshots(tenant_id, mailbox_id, adapted));
    },
    async quarantine(storage_key) {
      return camelize(await quarantine.quarantine_unreadable_object(tenant_id, storage_key));
    },
  };
}
