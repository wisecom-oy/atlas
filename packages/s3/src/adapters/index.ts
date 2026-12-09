export { S3ObjectStorage } from '@/adapters/s3-object-storage.adapter';
export { create_s3_client, S3_CLIENT_TOKEN } from '@/adapters/client/s3-client.factory';
export {
  ensure_bucket_exists,
  probe_bucket_immutability,
} from '@/adapters/bucket-management/s3-bucket-manager';
export {
  invalid_bucket_name_error,
  resolve_tenant_bucket,
} from '@/adapters/bucket-management/tenant-bucket-name';
export { ConfiguredBucketNameResolver } from '@/adapters/bucket-management/configured-bucket-name-resolver';
export { bucket_exists } from '@/adapters/bucket-management/s3-bucket-manager';
export {
  ObjectLockVersioningDisabledError,
  ObjectLockUnsupportedError,
  ObjectLockModeRejectedError,
} from '@/adapters/object-lock/object-lock.errors';
export {
  ConditionalWritesNotEnforcedError,
  PreconditionFailedError,
} from '@/adapters/conditional-writes/conditional-write.errors';
export { DefaultTenantContextFactory } from '@/adapters/tenant-context/tenant-context.factory';
export { S3IdentityRegistryRepository } from '@/adapters/s3-identity-registry-repository.adapter';
export { BucketCache } from '@/adapters/bucket-management/bucket-cache';
export { observe_storage_requests } from '@/adapters/request-observation/s3-request-observer';
