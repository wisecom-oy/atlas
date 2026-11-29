export type {
  ContactsConnector,
  ContactFolderDelta,
  GraphContactFolder,
  GraphContactPayload,
} from './connector.port';
export type { ContactsManifestRepository, ContactsDeltaCursorRepository } from './repository.port';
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
} from './use-case.port';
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
} from './api.port';
export type { ContactsStoredContact, ContactsStoredPhoto } from './stored-item.port';
export type { ContactsSaveUseCase, ContactsSaveOptions, ContactsSaveResult } from './save.port';
