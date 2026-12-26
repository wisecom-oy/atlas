import type { Container } from 'inversify';
import type {
  QuarantineUseCase,
  ReferencedContentUseCase,
  SnapshotPruneUseCase,
} from '@wisecom/atlas-types';
import {
  CONTACTS_QUARANTINE_USE_CASE_TOKEN,
  CONTACTS_REFERENCED_CONTENT_USE_CASE_TOKEN,
  CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import {
  read_camelized_manifests,
  with_camelized_partial_result,
} from '@/rejection-results/partial-listing';
import { with_camelized_outage_result } from '@/rejection-results/outage-partial-result';
import type {
  ContactsApi,
  ContactsBackupUseCase,
  ContactsCatalogUseCase,
  ContactsDeletionUseCase,
  ContactsRestoreUseCase,
  ContactsSaveUseCase,
  ContactsStatusUseCase,
  ContactsStatsUseCase,
  ContactsSdkRestoreOptions,
  ContactsVerificationUseCase,
  UserIdentityResolver,
} from '@wisecom/atlas-types';
import {
  CONTACTS_BACKUP_USE_CASE_TOKEN,
  CONTACTS_CATALOG_USE_CASE_TOKEN,
  CONTACTS_DELETION_USE_CASE_TOKEN,
  CONTACTS_RESTORE_USE_CASE_TOKEN,
  CONTACTS_SAVE_USE_CASE_TOKEN,
  CONTACTS_STATUS_USE_CASE_TOKEN,
  CONTACTS_STATS_USE_CASE_TOKEN,
  CONTACTS_VERIFICATION_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { run_with_cost_tracking } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import {
  adapt_operation_options,
  adapt_required_operation_options,
} from '@/operation-inputs/operation-options';
import { adapt_prune_options } from '@/operation-inputs/snapshot-prune-options';
import { resolve_target_owner_id } from '@/restore-target/restore-target-lookup';
import { resolve_owner_object_id } from '@/operation-inputs/owner-resolution';
import { split_target_tenant, with_restore_side } from '@/restore-target/target-tenant';
import { build_quarantine_api } from '@/namespaces/quarantine-api';
import { build_referenced_content_api } from '@/namespaces/referenced-content-api';

/** What the ContactsApi capability builders read: the tenant, its container and use cases. */
interface ContactsApiScope {
  readonly tenant_id: string;
  /** Resolves the restore side's container for each restore call. */
  readonly container: Container;
  readonly quarantine: QuarantineUseCase;
  readonly backup: ContactsBackupUseCase;
  readonly catalog: ContactsCatalogUseCase;
  readonly verification: ContactsVerificationUseCase;
  readonly deletion: ContactsDeletionUseCase;
  readonly prune: SnapshotPruneUseCase;
  readonly referenced_content: ReferencedContentUseCase;
  readonly save: ContactsSaveUseCase;
  readonly status: ContactsStatusUseCase;
  readonly stats: ContactsStatsUseCase;
  /** Resolves a mailbox address to its Entra object id through Microsoft 365. */
  readonly resolve_mailbox_id: (mailbox: string) => Promise<string>;
  /** Resolves a mailbox address for a method that only reads backups already in storage. */
  readonly resolve_stored_mailbox_id: (mailbox: string) => Promise<string>;
}

/** Builds the ContactsApi sub-namespace from the DI container. */
export function create_contacts_api(tenant_id: string, container: Container): ContactsApi {
  const scope = resolve_contacts_api_scope(tenant_id, container);
  return {
    ...build_contacts_backup_api(scope),
    ...build_contacts_restore_api(scope),
    ...build_contacts_save_api(scope),
    ...build_contacts_status_api(scope),
    ...build_contacts_stats_api(scope),
    ...build_contacts_catalog_api(scope),
    ...build_contacts_deletion_api(scope),
    ...build_quarantine_api(scope),
    ...build_referenced_content_api(scope, 'contacts'),
  };
}

/** Resolves the contacts use cases from the container and binds the mailbox id resolvers. */
function resolve_contacts_api_scope(tenant_id: string, container: Container): ContactsApiScope {
  const quarantine = container.get<QuarantineUseCase>(CONTACTS_QUARANTINE_USE_CASE_TOKEN);
  const backup = container.get<ContactsBackupUseCase>(CONTACTS_BACKUP_USE_CASE_TOKEN);
  const catalog = container.get<ContactsCatalogUseCase>(CONTACTS_CATALOG_USE_CASE_TOKEN);
  const verification = container.get<ContactsVerificationUseCase>(
    CONTACTS_VERIFICATION_USE_CASE_TOKEN,
  );
  const deletion = container.get<ContactsDeletionUseCase>(CONTACTS_DELETION_USE_CASE_TOKEN);
  const prune = container.get<SnapshotPruneUseCase>(CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN);
  const referenced_content = container.get<ReferencedContentUseCase>(
    CONTACTS_REFERENCED_CONTENT_USE_CASE_TOKEN,
  );
  const save = container.get<ContactsSaveUseCase>(CONTACTS_SAVE_USE_CASE_TOKEN);
  const status = container.get<ContactsStatusUseCase>(CONTACTS_STATUS_USE_CASE_TOKEN);
  const stats = container.get<ContactsStatsUseCase>(CONTACTS_STATS_USE_CASE_TOKEN);
  const identity = container.get<UserIdentityResolver>(USER_IDENTITY_RESOLVER_TOKEN);

  return {
    tenant_id,
    container,
    quarantine,
    backup,
    catalog,
    verification,
    deletion,
    prune,
    referenced_content,
    save,
    status,
    stats,
    resolve_mailbox_id: (mailbox) => resolve_owner_object_id(identity, tenant_id, mailbox),
    resolve_stored_mailbox_id: (mailbox) =>
      resolve_owner_object_id(identity, tenant_id, mailbox, 'stored_backups'),
  };
}

/** Builds the ContactsApi backup methods: `backup` and `verify`. */
function build_contacts_backup_api(
  scope: ContactsApiScope,
): Pick<ContactsApi, 'backup' | 'verify'> {
  const { tenant_id, backup, verification, resolve_mailbox_id, resolve_stored_mailbox_id } = scope;
  return {
    async backup(mailbox, options) {
      const mailbox_id = await resolve_mailbox_id(mailbox);
      return camelize(
        await with_camelized_outage_result(() =>
          backup.backup_contacts(tenant_id, mailbox_id, adapt_operation_options(options)),
        ),
      );
    },
    async verify(mailbox, snapshot_id, options) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await verification.verify_contacts_snapshot(
          tenant_id,
          mailbox_id,
          snapshot_id,
          adapt_operation_options(options),
        ),
      );
    },
  };
}

/** Builds the ContactsApi `restore` method, which can write to another mailbox or tenant. */
function build_contacts_restore_api(scope: ContactsApiScope): Pick<ContactsApi, 'restore'> {
  const { tenant_id, container, resolve_mailbox_id } = scope;
  // An email target is resolved to its object id, the key that mailbox's backups use. A
  // cross-tenant target resolves in its own tenant.
  const adapt_restore_options = async (
    options: Omit<ContactsSdkRestoreOptions, 'targetTenant'> | undefined,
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
    async restore(mailbox, options) {
      const mailbox_id = await resolve_mailbox_id(mailbox);
      const [target_tenant, own] = split_target_tenant(options);
      const target = own?.targetMailboxId;
      return camelize(
        await with_restore_side(
          container,
          target_tenant,
          target,
          'contacts.restore()',
          async (side) => {
            const use_case = side.container.get<ContactsRestoreUseCase>(
              CONTACTS_RESTORE_USE_CASE_TOKEN,
            );
            const adapted = await adapt_restore_options(own, side.target_identity);
            return use_case.restore_contacts(tenant_id, mailbox_id, adapted);
          },
        ),
      );
    },
  };
}

/** Builds the ContactsApi `checkStatus` method, which peeks at Graph delta state with its Graph cost. */
function build_contacts_status_api(scope: ContactsApiScope): Pick<ContactsApi, 'checkStatus'> {
  const { tenant_id, status, resolve_mailbox_id } = scope;
  return {
    async checkStatus(mailbox) {
      const [result, graph_cost] = await run_with_cost_tracking(async () =>
        status.check_contacts_status(tenant_id, await resolve_mailbox_id(mailbox)),
      );
      return camelize({ ...result, graph_cost });
    },
  };
}

/** Builds the ContactsApi `getStats` method, which reads stored backups only. */
function build_contacts_stats_api(scope: ContactsApiScope): Pick<ContactsApi, 'getStats'> {
  const { tenant_id, stats, resolve_stored_mailbox_id } = scope;
  return {
    async getStats(mailbox) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await stats.get_contacts_stats(tenant_id, mailbox_id));
    },
  };
}

/** Builds the ContactsApi `save` method, which exports a snapshot to an archive. */
function build_contacts_save_api(scope: ContactsApiScope): Pick<ContactsApi, 'save'> {
  const { tenant_id, save, resolve_stored_mailbox_id } = scope;
  return {
    async save(mailbox, options) {
      // Checked before the mailbox lookup, so a call without a snapshot fails at the boundary.
      const adapted = adapt_required_operation_options(options, 'contacts.save()');
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await save.save_snapshot(tenant_id, mailbox_id, adapted));
    },
  };
}

/** Builds the ContactsApi catalog methods, which read snapshots and stored contacts. */
function build_contacts_catalog_api(
  scope: ContactsApiScope,
): Pick<
  ContactsApi,
  'listSnapshots' | 'getSnapshot' | 'listSnapshotSummaries' | 'readContact' | 'readContactPhoto'
> {
  const { tenant_id, catalog, resolve_stored_mailbox_id } = scope;
  return {
    async listSnapshots(mailbox) {
      const resolved_id = await resolve_stored_mailbox_id(mailbox);
      return read_camelized_manifests(() =>
        catalog.list_contacts_snapshots(tenant_id, resolved_id),
      );
    },
    async getSnapshot(mailbox, snapshot_id) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await catalog.get_contacts_snapshot(tenant_id, mailbox_id, snapshot_id));
    },
    async listSnapshotSummaries(mailbox) {
      const resolved_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.list_contacts_snapshot_summaries(tenant_id, resolved_id),
        ),
      );
    },
    async readContact(mailbox, snapshot_id, contact_id) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(await catalog.read_contact(tenant_id, mailbox_id, snapshot_id, contact_id));
    },
    async readContactPhoto(mailbox, snapshot_id, contact_id) {
      const mailbox_id = await resolve_stored_mailbox_id(mailbox);
      return camelize(
        await catalog.read_contact_photo(tenant_id, mailbox_id, snapshot_id, contact_id),
      );
    },
  };
}

/** Builds the ContactsApi deletion methods, including snapshot pruning. */
function build_contacts_deletion_api(
  scope: ContactsApiScope,
): Pick<ContactsApi, 'deleteMailboxData' | 'deleteSnapshot' | 'pruneSnapshots'> {
  const { tenant_id, deletion, prune, resolve_mailbox_id } = scope;
  return {
    async deleteMailboxData(mailbox) {
      return camelize(
        await deletion.delete_mailbox_data(tenant_id, await resolve_mailbox_id(mailbox)),
      );
    },
    async deleteSnapshot(mailbox, snapshot_id) {
      const mailbox_id = await resolve_mailbox_id(mailbox);
      return camelize(await deletion.delete_snapshot(tenant_id, mailbox_id, snapshot_id));
    },
    async pruneSnapshots(mailbox, options) {
      const adapted = adapt_prune_options(options, 'contacts.pruneSnapshots');
      const mailbox_id = await resolve_mailbox_id(mailbox);
      return camelize(await prune.prune_snapshots(tenant_id, mailbox_id, adapted));
    },
  };
}
