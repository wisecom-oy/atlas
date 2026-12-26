export type {
  ObjectStorage,
  ObjectStorageEtagResult,
  StorageKeyPage,
  MultipartUploadHandle,
  CompletedMultipartUpload,
  StorageObjectLockMode,
  StorageObjectLockPolicy,
  StorageObjectRetention,
  StorageImmutabilityProbeRequest,
  StorageImmutabilityProbeResult,
  StorageObjectVersion,
  StorageDeleteTarget,
  StorageDeleteOutcome,
} from '@/ports/storage/object-storage.port';
export type { ManifestRepository } from '@/ports/storage/manifest-repository.port';
export type * from '@/ports/storage/readable-listing.port';
export type * from '@/ports/storage/quarantine.port';
export type { StorageDisposer } from '@/ports/storage/storage-disposer.port';
export type * from '@/ports/storage/storage-request-observer.port';
export type * from '@/ports/storage/storage-inventory.port';
export type * from '@/ports/storage/bucket-name-resolver.port';
