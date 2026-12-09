export type {
  DriveVersionPlacement,
  DriveVersionRestoreOptions,
  DriveRestoredVersion,
  DriveVersionRestoreResult,
} from '@/ports/drive/version-restore.port';
export type { LargeFileContent, StreamedFileContent } from '@/ports/drive/large-file-content.port';
export type { DriveOwnerRef, DriveRef } from '@/ports/drive/drive-ref.port';
export type { DriveUploadOptions, DriveUploadTarget } from '@/ports/drive/upload-target.port';
export type {
  DriveAccessGrantRequest,
  DriveLinkRequest,
  DriveRecipient,
  DriveSharingConnector,
  DriveSharingRefusal,
  DriveSharingWriteOutcome,
} from '@/ports/drive/drive-sharing.port';
export type {
  DriveRestoreSkippedItem,
  DriveSharingRestoreOptions,
  DriveSharingRestoreSummary,
} from '@/ports/drive/sharing-restore.port';
export type {
  DriveFolderColorItem,
  DriveItemPermissions,
  DrivePermissionListing,
} from '@/ports/drive/permission-listing.port';
export type {
  DriveFolderColorConnector,
  DriveFolderColorRestoreSummary,
} from '@/ports/drive/folder-color.port';
export type { OutcomeUnknownFile } from '@/ports/drive/outcome-unknown-file.port';
