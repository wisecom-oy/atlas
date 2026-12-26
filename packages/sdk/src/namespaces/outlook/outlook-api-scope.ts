import type { Container } from 'inversify';
import type {
  BackupUseCase,
  CatalogUseCase,
  DeletionUseCase,
  MailboxDiscoveryService,
  QuarantineUseCase,
  SaveUseCase,
  ReferencedContentUseCase,
  SnapshotPruneUseCase,
  StatsUseCase,
  StatusUseCase,
  TenantPurgeUseCase,
  UserIdentityResolver,
  VerificationUseCase,
} from '@wisecom/atlas-types';
import {
  BACKUP_USE_CASE_TOKEN,
  CATALOG_USE_CASE_TOKEN,
  DELETION_USE_CASE_TOKEN,
  MAILBOX_DISCOVERY_TOKEN,
  OUTLOOK_QUARANTINE_USE_CASE_TOKEN,
  OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN,
  OUTLOOK_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  SAVE_USE_CASE_TOKEN,
  STATS_USE_CASE_TOKEN,
  STATUS_USE_CASE_TOKEN,
  TENANT_PURGE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  VERIFICATION_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { resolve_owner_object_id } from '@/operation-inputs/owner-resolution';

/** What the OutlookApi capability builders read: the tenant, its container and use cases. */
export interface OutlookApiScope {
  readonly tenant_id: string;
  /** Resolves the restore side's container for each restore call. */
  readonly container: Container;
  readonly quarantine: QuarantineUseCase;
  readonly backup: BackupUseCase;
  readonly verification: VerificationUseCase;
  readonly catalog: CatalogUseCase;
  readonly deletion: DeletionUseCase;
  readonly tenant_purge: TenantPurgeUseCase;
  readonly prune: SnapshotPruneUseCase;
  readonly referenced_content: ReferencedContentUseCase;
  readonly save: SaveUseCase;
  readonly stats: StatsUseCase;
  readonly status: StatusUseCase;
  readonly discovery: MailboxDiscoveryService;
  readonly identity: UserIdentityResolver;
  /** Resolves a mailbox address to its Entra object id through Microsoft 365. */
  readonly resolve_object_id: (mailbox: string) => Promise<string>;
  /** Resolves a mailbox address for a method that only reads backups already in storage. */
  readonly resolve_stored_object_id: (mailbox: string) => Promise<string>;
}

/** Resolves the Outlook use cases from the container and binds the mailbox id resolvers. */
export function resolve_outlook_api_scope(
  tenant_id: string,
  container: Container,
): OutlookApiScope {
  const quarantine = container.get<QuarantineUseCase>(OUTLOOK_QUARANTINE_USE_CASE_TOKEN);
  const backup = container.get<BackupUseCase>(BACKUP_USE_CASE_TOKEN);
  const verification = container.get<VerificationUseCase>(VERIFICATION_USE_CASE_TOKEN);
  const catalog = container.get<CatalogUseCase>(CATALOG_USE_CASE_TOKEN);
  const deletion = container.get<DeletionUseCase>(DELETION_USE_CASE_TOKEN);
  const tenant_purge = container.get<TenantPurgeUseCase>(TENANT_PURGE_USE_CASE_TOKEN);
  const prune = container.get<SnapshotPruneUseCase>(OUTLOOK_SNAPSHOT_PRUNE_USE_CASE_TOKEN);
  const referenced_content = container.get<ReferencedContentUseCase>(
    OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN,
  );
  const save = container.get<SaveUseCase>(SAVE_USE_CASE_TOKEN);
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);
  const status = container.get<StatusUseCase>(STATUS_USE_CASE_TOKEN);
  const discovery = container.get<MailboxDiscoveryService>(MAILBOX_DISCOVERY_TOKEN);
  const identity = container.get<UserIdentityResolver>(USER_IDENTITY_RESOLVER_TOKEN);
  return {
    tenant_id,
    container,
    quarantine,
    backup,
    verification,
    catalog,
    deletion,
    tenant_purge,
    prune,
    referenced_content,
    save,
    stats,
    status,
    discovery,
    identity,
    resolve_object_id: (mailbox) => resolve_owner_object_id(identity, tenant_id, mailbox),
    resolve_stored_object_id: (mailbox) =>
      resolve_owner_object_id(identity, tenant_id, mailbox, 'stored_backups'),
  };
}
