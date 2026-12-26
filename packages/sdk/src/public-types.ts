import type {
  ObjectLockRequest as InternalObjectLockRequest,
  RetentionExtensionReport as InternalRetentionExtensionReport,
  StorageOwnerUsage as InternalStorageOwnerUsage,
  StorageUsage as InternalStorageUsage,
  StorageUsageTotals as InternalStorageUsageTotals,
} from '@wisecom/atlas-types';
import type { Camelize } from '@wisecom/atlas-types/public/case-convert';

export type { GraphServiceLimits, OperationCost, ServicePoolCost } from '@/public-values';

/** Requested Object Lock protection, as a caller writes it: `{ mode, retentionDays }`. */
export type ObjectLockRequest = Camelize<InternalObjectLockRequest>;

/** What a backup with `extendRetention` did to the objects its snapshot reuses. */
export type RetentionExtensionReport = Camelize<InternalRetentionExtensionReport>;

/** Physical usage of a tenant bucket, as `getStorageUsage` returns it. */
export type StorageUsage = Camelize<InternalStorageUsage>;

/** Counts for one workload or owner within a `StorageUsage`. */
export type StorageUsageTotals = Camelize<InternalStorageUsageTotals>;

/** One owner or site row of the `owner` breakdown. */
export type StorageOwnerUsage = Camelize<InternalStorageOwnerUsage>;
