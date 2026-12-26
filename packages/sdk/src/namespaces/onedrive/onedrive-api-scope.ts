import type { Container } from 'inversify';
import type {
  QuarantineUseCase,
  OneDriveBackupUseCase,
  OneDriveVerificationUseCase,
  OneDriveCatalogUseCase,
  OneDriveVersionRestoreUseCase,
  OneDriveSaveUseCase,
  OneDriveDeletionUseCase,
  ReferencedContentUseCase,
  SnapshotPruneUseCase,
  OneDriveStatusUseCase,
  UserIdentityResolver,
  StatsUseCase,
} from '@wisecom/atlas-types';
import {
  ONEDRIVE_QUARANTINE_USE_CASE_TOKEN,
  ONEDRIVE_BACKUP_USE_CASE_TOKEN,
  ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  ONEDRIVE_CATALOG_USE_CASE_TOKEN,
  ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_SAVE_USE_CASE_TOKEN,
  ONEDRIVE_DELETION_USE_CASE_TOKEN,
  ONEDRIVE_REFERENCED_CONTENT_USE_CASE_TOKEN,
  ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  ONEDRIVE_STATUS_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  STATS_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { resolve_owner_object_id } from '@/operation-inputs/owner-resolution';

/** What the OneDriveApi capability builders read: the tenant, its container and use cases. */
export interface OneDriveApiScope {
  readonly tenant_id: string;
  /** Resolves the restore side's container for each restore call. */
  readonly container: Container;
  readonly quarantine: QuarantineUseCase;
  readonly backup: OneDriveBackupUseCase;
  readonly verification: OneDriveVerificationUseCase;
  readonly catalog: OneDriveCatalogUseCase;
  readonly version_restore: OneDriveVersionRestoreUseCase;
  readonly save: OneDriveSaveUseCase;
  readonly deletion: OneDriveDeletionUseCase;
  readonly prune: SnapshotPruneUseCase;
  readonly referenced_content: ReferencedContentUseCase;
  readonly status: OneDriveStatusUseCase;
  readonly stats: StatsUseCase;
  readonly identity: UserIdentityResolver;
  /** Resolves an owner address to its Entra object id through Microsoft 365. */
  readonly resolve_owner_id: (owner: string) => Promise<string>;
  /** Resolves an owner address for a method that only reads backups already in storage. */
  readonly resolve_stored_owner_id: (owner: string) => Promise<string>;
}

/** Resolves the OneDrive use cases from the container and binds the owner id resolvers. */
export function resolve_onedrive_api_scope(
  tenant_id: string,
  container: Container,
): OneDriveApiScope {
  const quarantine = container.get<QuarantineUseCase>(ONEDRIVE_QUARANTINE_USE_CASE_TOKEN);
  const backup = container.get<OneDriveBackupUseCase>(ONEDRIVE_BACKUP_USE_CASE_TOKEN);
  const verification = container.get<OneDriveVerificationUseCase>(
    ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  );
  const catalog = container.get<OneDriveCatalogUseCase>(ONEDRIVE_CATALOG_USE_CASE_TOKEN);
  const version_restore = container.get<OneDriveVersionRestoreUseCase>(
    ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  );
  const save = container.get<OneDriveSaveUseCase>(ONEDRIVE_SAVE_USE_CASE_TOKEN);
  const deletion = container.get<OneDriveDeletionUseCase>(ONEDRIVE_DELETION_USE_CASE_TOKEN);
  const prune = container.get<SnapshotPruneUseCase>(ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN);
  const referenced_content = container.get<ReferencedContentUseCase>(
    ONEDRIVE_REFERENCED_CONTENT_USE_CASE_TOKEN,
  );
  const status = container.get<OneDriveStatusUseCase>(ONEDRIVE_STATUS_USE_CASE_TOKEN);
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);

  const identity = container.get<UserIdentityResolver>(USER_IDENTITY_RESOLVER_TOKEN);

  return {
    tenant_id,
    container,
    quarantine,
    backup,
    verification,
    catalog,
    version_restore,
    save,
    deletion,
    prune,
    referenced_content,
    status,
    stats,
    identity,
    resolve_owner_id: (owner) => resolve_owner_object_id(identity, tenant_id, owner),
    resolve_stored_owner_id: (owner) =>
      resolve_owner_object_id(identity, tenant_id, owner, 'stored_backups'),
  };
}
