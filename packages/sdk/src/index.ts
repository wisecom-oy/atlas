/**
 * The public `@wisecom/atlas-sdk` surface.
 *
 * Enumerated rather than re-exported wholesale. `export * from '@wisecom/atlas-types'` published
 * every internal port, DI token and service interface as public API, which meant the snake_case
 * internals were the SDK's vocabulary and any internal rename was a consumer's breaking change
 * (issue #45). Everything below is camelCase, converted at the boundary.
 */
export { createAtlasInstance } from '@/instance-lifecycle/atlas-instance.adapter';
export { create_tenant as createTenant } from '@/restore-target/target-tenant';
export { getGraphCost, getStorageUsageToken, GRAPH_SERVICE_LIMITS } from '@/public-values';
export {
  MIN_PASSPHRASE_BYTES,
  passphraseByteLength,
  isAcceptablePassphrase,
  tenantBucketName,
  isValidBucketName,
  canonicalSiteId,
  normalizeOwnerId,
  parseTeamId,
  isFileStorageContainerSite,
  GRAPH_SERVICE_POOLS,
} from '@/contract';

export type { AtlasInstance, AtlasInstanceConfig } from '@wisecom/atlas-types';
export type { AtlasTenant, AtlasTenantConfig } from '@wisecom/atlas-types';
export type { LogSink, LogFields } from '@wisecom/atlas-types';
export type {
  StorageRequestEvent,
  StorageRequestObserver,
  StorageRequestWorkload,
  StorageKeyClass,
} from '@wisecom/atlas-types';

export type { SnapshotItemPageOptions } from '@wisecom/atlas-types';

export type {
  OutlookApi,
  OutlookBackupOptions,
  OutlookBackupResult,
  OutlookVerificationOptions,
  OutlookVerificationResult,
  OutlookRestoreOptions,
  OutlookRestoreResult,
  OutlookSaveOptions,
  OutlookSaveResult,
  OutlookMailboxSummary,
  OutlookSnapshotItem,
  OutlookSnapshotManifest,
  OutlookSdkSnapshotSummary,
  OutlookReadMessageResult,
  OutlookDeletionResult,
  OutlookMailboxStats,
  OutlookMailboxStatus,
  OutlookTenantMailbox,
  OutlookMailboxDiscoveryOptions,
} from '@wisecom/atlas-types';

export type {
  OneDriveApi,
  OneDriveSdkBackupOptions,
  OneDriveSdkBackupResult,
  OneDriveSdkVerificationOptions,
  OneDriveSdkVerificationResult,
  OneDriveSdkRestoreOptions,
  OneDriveSdkRestoreResult,
  OneDriveSdkVersionRestoreOptions,
  OneDriveSdkVersionRestoreResult,
  OneDriveSdkSaveOptions,
  OneDriveSdkSaveResult,
  OneDriveSdkSnapshotManifest,
  OneDriveSdkSnapshotItem,
  OneDriveSdkSnapshotSummary,
  OneDriveSdkFileVersion,
  OneDriveSdkPermissionListing,
  OneDriveSdkDeletionResult,
  OneDriveSdkStatusResult,
  OneDriveSdkStats,
} from '@wisecom/atlas-types';

export type {
  ContactsApi,
  ContactsSdkBackupOptions,
  ContactsSdkBackupResult,
  ContactsSdkVerificationOptions,
  ContactsSdkVerificationResult,
  ContactsSdkRestoreOptions,
  ContactsSdkRestoreResult,
  ContactsSdkSnapshotManifest,
  ContactsSdkSnapshotSummary,
  ContactsSdkDeletionResult,
  ContactsSdkStoredContact,
  ContactsSdkStoredPhoto,
  ContactsSdkSaveOptions,
  ContactsSdkSaveResult,
  ContactsSdkStatusResult,
  ContactsSdkStats,
} from '@wisecom/atlas-types';

export type {
  CalendarApi,
  CalendarSdkBackupOptions,
  CalendarSdkBackupResult,
  CalendarSdkVerificationOptions,
  CalendarSdkVerificationResult,
  CalendarSdkRestoreOptions,
  CalendarSdkRestoreResult,
  CalendarSdkSnapshotManifest,
  CalendarSdkSnapshotSummary,
  CalendarSdkDeletionResult,
  CalendarSdkStoredEvent,
  CalendarSdkStoredAttachment,
  CalendarSdkSaveOptions,
  CalendarSdkSaveResult,
  CalendarSdkStatusResult,
  CalendarSdkStats,
} from '@wisecom/atlas-types';

export type {
  SharePointApi,
  SharePointSdkBackupOptions,
  SharePointSdkBackupResult,
  SharePointSdkVerificationOptions,
  SharePointSdkVerificationResult,
  SharePointSdkRestoreOptions,
  SharePointSdkRestoreResult,
  SharePointSdkVersionRestoreOptions,
  SharePointSdkVersionRestoreResult,
  SharePointSdkSaveOptions,
  SharePointSdkSaveResult,
  SharePointSdkSnapshotManifest,
  SharePointSdkSnapshotItem,
  SharePointSdkSnapshotSummary,
  SharePointSdkFileVersion,
  SharePointSdkPermissionListing,
  SharePointSdkDeletionResult,
  SharePointSdkStatusResult,
  SharePointSdkSite,
  SharePointSdkStats,
} from '@wisecom/atlas-types';

export type {
  TeamsApi,
  TeamsSdkBackupOptions,
  TeamsSdkBackupResult,
  TeamsSdkVerificationOptions,
  TeamsSdkVerificationResult,
  TeamsSdkSaveOptions,
  TeamsSdkSaveResult,
  TeamsSdkChannelPageOptions,
  TeamsSdkChannelPage,
  TeamsSdkStoredHostedContent,
  TeamsSdkSnapshotIndex,
  TeamsSdkSnapshotListing,
  TeamsSdkTeamStatus,
  TeamsSdkTeam,
  TeamsSdkDeletionResult,
} from '@wisecom/atlas-types';

export type { KeysApi, KeysRewrapOptions, KeysPurgeOptions } from '@wisecom/atlas-types';

export type { SnapshotPruneSdkOptions, SnapshotPruneSdkResult } from '@wisecom/atlas-types';
export type { ReferencedContentSdkOptions, ReferencedContentSdkResult } from '@wisecom/atlas-types';

export type {
  SdkOperationOptions,
  OperationProgressEvent,
  OperationProgressPhase,
  OperationProgressCallback,
} from '@wisecom/atlas-types';

export type { VerificationFailure, VerificationFailureReason } from '@wisecom/atlas-types';
export type { ObjectLockMode, BackupSyncMode } from '@wisecom/atlas-types';
export type { GraphServicePool, ThrottleCoordinator, ThrottleScope } from '@wisecom/atlas-types';
export type {
  OwnerExclusion,
  OwnerExclusionRequest,
  OwnerExclusionResult,
  OwnerExclusionGrant,
  OwnerExclusionRefusal,
  OwnerLeaseWorkload,
  OwnerLeaseOperation,
  WriterExclusionMode,
} from '@wisecom/atlas-types';

/**
 * These carry converted fields, so the public name resolves to the converted type. Exporting the
 * internal declaration next to a camelised value would tell a consumer that `requests_total`
 * exists on something that only has `requestsTotal`.
 */
export type {
  OperationCost,
  ServicePoolCost,
  GraphServiceLimits,
  ObjectLockRequest,
  RetentionExtensionReport,
  StorageUsage,
  StorageUsageTotals,
  StorageOwnerUsage,
} from '@/public-types';
export type { SdkQuarantineResult as QuarantineResult } from '@wisecom/atlas-types';
export type {
  StorageUsageOptions,
  StorageUsageBreakdown,
  StorageUsageWorkload,
  LogicalWorkload,
} from '@wisecom/atlas-types';

export {
  AtlasError,
  AuthError,
  MailboxNotLicensedError,
  NotFoundError,
  DataKeyMissingError,
  ThrottledError,
  WrongPassphraseError,
  ObjectLockRetainedError,
  StorageError,
  ConfigError,
  UnreadableObjectsError,
  SnapshotChainGapError,
  UnreadableStateError,
  SnapshotNotNewestError,
  StoredObjectConflictError,
  RefusedWriteError,
  OwnerBusyError,
  OwnerLeaseLostError,
  MissingGraphPermissionsError,
  GraphAccessRefusedError,
  GraphUnavailableError,
  ListingIncompleteError,
  StorageUnavailableError,
  StorageFullError,
} from '@wisecom/atlas-types';
export type {
  AtlasErrorCode,
  GraphAccessRefusalReason,
  SharePointSiteKind,
} from '@wisecom/atlas-types';
export {
  ObjectLockVersioningDisabledError,
  ObjectLockUnsupportedError,
  ObjectLockModeRejectedError,
  PreconditionFailedError,
  ConditionalWritesNotEnforcedError,
} from '@wisecom/atlas-s3';
