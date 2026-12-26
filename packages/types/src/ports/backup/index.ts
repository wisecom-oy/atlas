export type { MailboxDeltaCursorRepository } from '@/ports/backup/delta-cursor-repository.port';
export type {
  BackupUseCase,
  SyncOptions,
  SyncResult,
  BackupSyncSummary,
  FolderFailure,
  BackupSyncMode,
  NoSnapshotReason,
  BackupProgressReporter,
  ObjectLockPolicy,
  ObjectLockMode,
  ObjectLockRequest,
  RetentionExtensionReport,
} from '@/ports/backup/use-case.port';
export type {
  TenantBackupOptions,
  MailboxBackupOutcome,
  TenantBackupResult,
  TenantBackupOrchestrator,
} from '@/ports/backup/orchestrator.port';
export type { TenantProgressReporter } from '@/ports/backup/tenant-progress.port';
