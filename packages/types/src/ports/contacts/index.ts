export type {
  ContactsConnector,
  ContactFolderDelta,
  GraphContactFolder,
  GraphContactPayload,
} from '@/ports/contacts/connector.port';
export type {
  ContactsManifestRepository,
  ContactsDeltaCursorRepository,
} from '@/ports/contacts/repository.port';
export type {
  ContactsBackupOptions,
  ContactsBackupSummary,
  ContactsBackupResult,
  ContactsRestoreOptions,
  ContactsRestoreResult,
  ContactsBackupUseCase,
  ContactsRestoreUseCase,
  ContactsCatalogUseCase,
  ContactsVerificationUseCase,
  ContactsDeletionUseCase,
} from '@/ports/contacts/use-case.port';
export type {
  ContactsApi,
  ContactsSdkBackupOptions,
  ContactsSdkBackupResult,
  ContactsSdkRestoreOptions,
  ContactsSdkRestoreResult,
  ContactsSdkVerificationOptions,
  ContactsSdkVerificationResult,
  ContactsSdkSnapshotManifest,
  ContactsSdkSnapshotSummary,
  ContactsSdkDeletionResult,
  ContactsSdkStoredContact,
  ContactsSdkStoredPhoto,
  ContactsSdkSaveOptions,
  ContactsSdkSaveResult,
  ContactsSdkStatusResult,
  ContactsSdkStats,
} from '@/ports/contacts/api.port';
export type { ContactsStoredContact, ContactsStoredPhoto } from '@/ports/contacts/stored-item.port';
export type {
  ContactsSaveUseCase,
  ContactsSaveOptions,
  ContactsSaveResult,
} from '@/ports/contacts/save.port';
export type {
  ContactFolderStatus,
  ContactsStatusResult,
  ContactsStatusUseCase,
} from '@/ports/contacts/status.port';
export type { ContactsStatsUseCase } from '@/ports/contacts/stats.port';
