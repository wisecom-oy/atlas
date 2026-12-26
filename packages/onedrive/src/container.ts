import { type Container } from 'inversify';
import {
  ONEDRIVE_QUARANTINE_USE_CASE_TOKEN,
  ONEDRIVE_REFERENCED_CONTENT_USE_CASE_TOKEN,
  ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  ONEDRIVE_CONNECTOR_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  ONEDRIVE_DELTA_CURSOR_REPOSITORY_TOKEN,
  ONEDRIVE_BACKUP_USE_CASE_TOKEN,
  ONEDRIVE_CATALOG_USE_CASE_TOKEN,
  ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  ONEDRIVE_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_SAVE_USE_CASE_TOKEN,
  ONEDRIVE_STATUS_USE_CASE_TOKEN,
  ONEDRIVE_DELETION_USE_CASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  THROTTLE_COORDINATOR_TOKEN,
} from '@wisecom/atlas-types';
import type { ThrottleCoordinator } from '@wisecom/atlas-types';
import { scope_connector_throttling } from '@wisecom/atlas-m365-graph';
import { GraphOneDriveConnector } from '@/adapters/graph-onedrive-connector.adapter';
import { S3OneDriveManifestRepository } from '@/adapters/s3-onedrive-manifest-repository.adapter';
import { S3OneDriveDeltaCursorRepository } from '@/adapters/s3-onedrive-delta-cursor-repository.adapter';
import { S3OneDriveFileVersionIndexRepository } from '@/adapters/s3-onedrive-file-version-index-repository.adapter';
import { OneDriveBackupService } from '@/services/backup/backup.service';
import { OneDriveRestoreService } from '@/services/restore/restore.service';
import { OneDriveSaveService } from '@/services/save/save.service';
import { OneDriveVersionRestoreService } from '@/services/restore/version-restore.service';
import { OneDriveCatalogService } from '@/services/catalog/catalog.service';
import { OneDriveVerificationService } from '@/services/verification/verification.service';
import { OneDriveStatusService } from '@/services/status/status.service';
import { OneDriveQuarantineService } from '@/services/quarantine/quarantine.service';
import { OneDriveSnapshotPruneService } from '@/services/retention/prune.service';
import { OneDriveReferencedContentService } from '@/services/retention/referenced-content.service';
import { OneDriveDeletionService } from '@/services/deletion/deletion.service';

/** Registers OneDrive-specific DI bindings. Requires TENANT_CONTEXT_FACTORY_TOKEN to be bound first. */
export function bind_onedrive(container: Container): void {
  if (!container.isBound(TENANT_CONTEXT_FACTORY_TOKEN)) {
    throw new Error(
      'TENANT_CONTEXT_FACTORY_TOKEN must be bound before calling bind_onedrive. ' +
        'Call bind_s3_storage() first.',
    );
  }
  container.bind(GraphOneDriveConnector).toSelf().inSingletonScope();
  container
    .bind(ONEDRIVE_CONNECTOR_TOKEN)
    .toDynamicValue((ctx) =>
      scope_connector_throttling(
        ctx.get(GraphOneDriveConnector),
        ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN),
        'sharepoint_onedrive',
      ),
    )
    .inSingletonScope();
  container
    .bind(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN)
    .to(S3OneDriveManifestRepository)
    .inSingletonScope();
  container
    .bind(ONEDRIVE_DELTA_CURSOR_REPOSITORY_TOKEN)
    .to(S3OneDriveDeltaCursorRepository)
    .inSingletonScope();
  container
    .bind(ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    .to(S3OneDriveFileVersionIndexRepository)
    .inSingletonScope();
  container.bind(OneDriveBackupService).toSelf().inSingletonScope();
  container
    .bind(ONEDRIVE_BACKUP_USE_CASE_TOKEN)
    .toDynamicValue((ctx) =>
      scope_connector_throttling(
        ctx.get(OneDriveBackupService),
        ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN),
        'sharepoint_onedrive',
      ),
    )
    .inSingletonScope();
  container.bind(ONEDRIVE_CATALOG_USE_CASE_TOKEN).to(OneDriveCatalogService).inSingletonScope();
  container
    .bind(ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN)
    .to(OneDriveVersionRestoreService)
    .inSingletonScope();
  container
    .bind(ONEDRIVE_VERIFICATION_USE_CASE_TOKEN)
    .to(OneDriveVerificationService)
    .inSingletonScope();
  container.bind(ONEDRIVE_RESTORE_USE_CASE_TOKEN).to(OneDriveRestoreService).inSingletonScope();
  container.bind(ONEDRIVE_SAVE_USE_CASE_TOKEN).to(OneDriveSaveService).inSingletonScope();
  container.bind(ONEDRIVE_STATUS_USE_CASE_TOKEN).to(OneDriveStatusService).inSingletonScope();
  container
    .bind(ONEDRIVE_QUARANTINE_USE_CASE_TOKEN)
    .to(OneDriveQuarantineService)
    .inSingletonScope();
  container
    .bind(ONEDRIVE_SNAPSHOT_PRUNE_USE_CASE_TOKEN)
    .to(OneDriveSnapshotPruneService)
    .inSingletonScope();
  container
    .bind(ONEDRIVE_REFERENCED_CONTENT_USE_CASE_TOKEN)
    .to(OneDriveReferencedContentService)
    .inSingletonScope();
  container.bind(ONEDRIVE_DELETION_USE_CASE_TOKEN).to(OneDriveDeletionService).inSingletonScope();
}
