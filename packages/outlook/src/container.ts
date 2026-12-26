import { type Container } from 'inversify';
import {
  CATALOG_USE_CASE_TOKEN,
  DELETION_USE_CASE_TOKEN,
  OUTLOOK_QUARANTINE_USE_CASE_TOKEN,
  OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN,
  OUTLOOK_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  MAILBOX_CONNECTOR_TOKEN,
  RESTORE_CONNECTOR_TOKEN,
  MAILBOX_DISCOVERY_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
  BACKUP_USE_CASE_TOKEN,
  RESTORE_USE_CASE_TOKEN,
  SAVE_USE_CASE_TOKEN,
  STATUS_USE_CASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  TENANT_ORCHESTRATOR_TOKEN,
  THROTTLE_COORDINATOR_TOKEN,
  VERIFICATION_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import type { SnapshotPruneUseCase, ThrottleCoordinator } from '@wisecom/atlas-types';
import { GraphMailboxConnector } from '@/adapters/graph-mailbox-connector.adapter';
import { GraphRestoreConnector } from '@/adapters/graph-restore-connector.adapter';
import { GraphMailboxDiscoveryAdapter } from '@/adapters/graph-mailbox-discovery.adapter';
import { CostTrackingRestoreConnector } from '@/adapters/cost-tracking-restore-connector.adapter';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { S3MailboxDeltaCursorRepository } from '@/adapters/s3-mailbox-delta-cursor-repository.adapter';
import { RateLimitedGraphConnector, scope_connector_throttling } from '@wisecom/atlas-m365-graph';
import { DefaultOwnerRateLimiterFactory } from '@wisecom/atlas-core/services/shared/graph-traffic/owner-rate-limiter';
import { EXCHANGE_MAILBOX_RATE_LIMITS } from '@/adapters/exchange-mailbox-rate-limits';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import { RestoreService } from '@/services/restore/restore.service';
import { SaveService } from '@/services/save/save.service';
import { MailboxStatusService } from '@/services/status/mailbox-status.service';
import { DefaultTenantBackupOrchestrator } from '@/services/backup/tenant-backup-orchestrator';
import { OutlookQuarantineService } from '@/services/quarantine/quarantine.service';
import { OutlookSnapshotPruneService } from '@/services/retention/prune.service';
import { OutlookReferencedContentService } from '@/services/retention/referenced-content.service';
import { CatalogService } from '@/services/catalog/catalog.service';
import { VerificationService } from '@/services/verification/verification.service';
import { DeletionService } from '@/services/deletion/deletion.service';

/**
 * Registers Outlook Graph adapters, S3 repositories and the backup, restore, save, status, catalog,
 * verification, deletion and prune use cases on the container. Requires
 * TENANT_CONTEXT_FACTORY_TOKEN to be bound first.
 */
export function bind_outlook(container: Container): void {
  if (!container.isBound(TENANT_CONTEXT_FACTORY_TOKEN)) {
    throw new Error(
      'TENANT_CONTEXT_FACTORY_TOKEN must be bound before calling bind_outlook. ' +
        'Call bind_s3_storage() first.',
    );
  }
  container.bind(GraphMailboxConnector).toSelf().inSingletonScope();
  // Each mailbox it reads runs a request-window timer, so a disposed container must stop them, or
  // every cross-tenant restore in a long-lived process leaves one behind (issue #1136).
  container
    .bind<RateLimitedGraphConnector>(MAILBOX_CONNECTOR_TOKEN)
    .toDynamicValue((ctx) => {
      const inner = ctx.get(GraphMailboxConnector);
      const throttle = ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN);
      return new RateLimitedGraphConnector(
        inner,
        new DefaultOwnerRateLimiterFactory(EXCHANGE_MAILBOX_RATE_LIMITS),
        throttle,
      );
    })
    .inSingletonScope()
    .onDeactivation((connector) => connector.shutdown());

  container.bind(GraphRestoreConnector).toSelf().inSingletonScope();
  container
    .bind(RESTORE_CONNECTOR_TOKEN)
    .toDynamicValue((ctx) => {
      const inner = ctx.get(GraphRestoreConnector);
      const throttle = ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN);
      return scope_connector_throttling(
        new CostTrackingRestoreConnector(inner),
        throttle,
        'outlook',
        { owner_argument: 1 },
      );
    })
    .inSingletonScope();
  container.bind(GraphMailboxDiscoveryAdapter).toSelf().inSingletonScope();
  container
    .bind(MAILBOX_DISCOVERY_TOKEN)
    .toDynamicValue((ctx) =>
      scope_connector_throttling(
        ctx.get(GraphMailboxDiscoveryAdapter),
        ctx.get<ThrottleCoordinator>(THROTTLE_COORDINATOR_TOKEN),
        'identity',
      ),
    )
    .inSingletonScope();
  container.bind(MANIFEST_REPOSITORY_TOKEN).to(S3OutlookManifestRepository).inSingletonScope();
  container
    .bind(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN)
    .to(S3MailboxDeltaCursorRepository)
    .inSingletonScope();

  container.bind(MailboxSyncService).toSelf();
  container.bind(BACKUP_USE_CASE_TOKEN).toService(MailboxSyncService);
  container.bind(RestoreService).toSelf();
  container.bind(RESTORE_USE_CASE_TOKEN).toService(RestoreService);
  container.bind(SaveService).toSelf();
  container.bind(SAVE_USE_CASE_TOKEN).toService(SaveService);
  container.bind(MailboxStatusService).toSelf();
  container.bind(STATUS_USE_CASE_TOKEN).toService(MailboxStatusService);
  container.bind(CatalogService).toSelf();
  container.bind(CATALOG_USE_CASE_TOKEN).toService(CatalogService);
  container.bind(VerificationService).toSelf();
  container.bind(VERIFICATION_USE_CASE_TOKEN).toService(VerificationService);
  container.bind(DeletionService).toSelf();
  container.bind(DELETION_USE_CASE_TOKEN).toService(DeletionService);
  container.bind(DefaultTenantBackupOrchestrator).toSelf();
  container.bind(TENANT_ORCHESTRATOR_TOKEN).toService(DefaultTenantBackupOrchestrator);
  container.bind(OUTLOOK_QUARANTINE_USE_CASE_TOKEN).to(OutlookQuarantineService).inSingletonScope();
  container.bind(OutlookSnapshotPruneService).toSelf();
  container
    .bind<SnapshotPruneUseCase>(OUTLOOK_SNAPSHOT_PRUNE_USE_CASE_TOKEN)
    .toService(OutlookSnapshotPruneService);
  container
    .bind(OUTLOOK_REFERENCED_CONTENT_USE_CASE_TOKEN)
    .to(OutlookReferencedContentService)
    .inSingletonScope();
}
