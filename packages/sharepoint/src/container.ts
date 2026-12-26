import { type Container } from 'inversify';
import {
  SHAREPOINT_QUARANTINE_USE_CASE_TOKEN,
  SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN,
  SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  SHAREPOINT_DELTA_CURSOR_REPOSITORY_TOKEN,
  SHAREPOINT_BACKUP_USE_CASE_TOKEN,
  SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN,
  SHAREPOINT_VERIFICATION_USE_CASE_TOKEN,
  SHAREPOINT_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_SAVE_USE_CASE_TOKEN,
  SHAREPOINT_CATALOG_USE_CASE_TOKEN,
  SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_STATUS_USE_CASE_TOKEN,
  SHAREPOINT_DELETION_USE_CASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  THROTTLE_COORDINATOR_TOKEN,
} from '@wisecom/atlas-types';
import type { ThrottleCoordinator } from '@wisecom/atlas-types';
import { scope_connector_throttling } from '@wisecom/atlas-m365-graph';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { S3SharePointDeltaCursorRepository } from '@/adapters/s3-sharepoint-delta-cursor-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { SharePointBackupService } from '@/services/backup/backup.service';
import { SharePointSiteTreeBackupService } from '@/services/backup/site-tree-backup.service';
import { SharePointVerificationService } from '@/services/verification/verification.service';
import { SharePointRestoreService } from '@/services/restore/restore.service';
import { SharePointSaveService } from '@/services/save/save.service';
import { SharePointVersionRestoreService } from '@/services/restore/version-restore.service';
import { SharePointCatalogService } from '@/services/catalog/catalog.service';
import { SharePointStatusService } from '@/services/status/status.service';
import { SharePointQuarantineService } from '@/services/quarantine/quarantine.service';
import { SharePointSnapshotPruneService } from '@/services/retention/prune.service';
import { SharePointReferencedContentService } from '@/services/retention/referenced-content.service';
import { SharePointDeletionService } from '@/services/deletion/deletion.service';

/** Registers SharePoint-specific DI bindings. Requires TENANT_CONTEXT_FACTORY_TOKEN to be bound first. */
export function bind_sharepoint(container: Container): void {
  if (!container.isBound(TENANT_CONTEXT_FACTORY_TOKEN)) {
    throw new Error(
      'TENANT_CONTEXT_FACTORY_TOKEN must be bound before calling bind_sharepoint. ' +
        'Call bind_s3_storage() first.',
    );
  }
  container.bind(GraphSharePointConnector).toSelf().inSingletonScope();
  container
    .bind(SHAREPOINT_CONNECTOR_TOKEN)
    .toDynamicValue((ctx) =>
      scope_connector_throttling(
        ctx.get(GraphSharePointConnector),
        ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN),
        'sharepoint_onedrive',
      ),
    )
    .inSingletonScope();
  container
    .bind(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    .to(S3SharePointManifestRepository)
    .inSingletonScope();
  container
    .bind(SHAREPOINT_DELTA_CURSOR_REPOSITORY_TOKEN)
    .to(S3SharePointDeltaCursorRepository)
    .inSingletonScope();
  container
    .bind(SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    .to(S3SharePointFileVersionIndexRepository)
    .inSingletonScope();
  container.bind(SharePointBackupService).toSelf().inSingletonScope();
  container
    .bind(SHAREPOINT_BACKUP_USE_CASE_TOKEN)
    .toDynamicValue((ctx) =>
      scope_connector_throttling(
        ctx.get(SharePointBackupService),
        ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN),
        'sharepoint_onedrive',
      ),
    )
    .inSingletonScope();
  container
    .bind(SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN)
    .to(SharePointSiteTreeBackupService)
    .inSingletonScope();
  container
    .bind(SHAREPOINT_VERIFICATION_USE_CASE_TOKEN)
    .to(SharePointVerificationService)
    .inSingletonScope();
  container.bind(SHAREPOINT_RESTORE_USE_CASE_TOKEN).to(SharePointRestoreService).inSingletonScope();
  container.bind(SHAREPOINT_SAVE_USE_CASE_TOKEN).to(SharePointSaveService).inSingletonScope();
  container.bind(SHAREPOINT_CATALOG_USE_CASE_TOKEN).to(SharePointCatalogService).inSingletonScope();
  container
    .bind(SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN)
    .to(SharePointVersionRestoreService)
    .inSingletonScope();
  container.bind(SHAREPOINT_STATUS_USE_CASE_TOKEN).to(SharePointStatusService).inSingletonScope();
  container
    .bind(SHAREPOINT_QUARANTINE_USE_CASE_TOKEN)
    .to(SharePointQuarantineService)
    .inSingletonScope();
  container
    .bind(SHAREPOINT_SNAPSHOT_PRUNE_USE_CASE_TOKEN)
    .to(SharePointSnapshotPruneService)
    .inSingletonScope();
  container
    .bind(SHAREPOINT_REFERENCED_CONTENT_USE_CASE_TOKEN)
    .to(SharePointReferencedContentService)
    .inSingletonScope();
  container
    .bind(SHAREPOINT_DELETION_USE_CASE_TOKEN)
    .to(SharePointDeletionService)
    .inSingletonScope();
}
