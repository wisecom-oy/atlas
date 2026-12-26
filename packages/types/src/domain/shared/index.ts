export type { Tenant } from '@/domain/shared/tenant';
export type { Snapshot } from '@/domain/shared/snapshot';
export { SnapshotStatus } from '@/domain/shared/snapshot';
export type { BackupObject } from '@/domain/shared/backup-object';
export type {
  FailedItemRecord,
  FailedItemLedger,
  NotFoundStreak,
} from '@/domain/shared/failed-item';
export type { PendingVersionCapture } from '@/domain/shared/pending-version-capture';
export type {
  IdentityRegistry,
  IdentityRegistryEntry,
  IdentityEntryStatus,
} from '@/domain/shared/identity-registry';
export type { SnapshotChainLink } from '@/domain/shared/snapshot-chain';
export type * from '@/domain/shared/snapshot-summary';
export { HASHED_OBJECT_ID_LENGTH } from '@/domain/shared/snapshot-summary';
