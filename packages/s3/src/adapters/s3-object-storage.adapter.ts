import {
  GetObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { StorageError } from '@wisecom/atlas-types';
import type {
  ObjectStorage,
  ObjectStorageEtagResult,
  StorageKeyPage,
  MultipartUploadHandle,
  StorageConditionalWriteCheck,
  StorageDeleteOutcome,
  StorageDeleteTarget,
  StorageImmutabilityProbeRequest,
  StorageImmutabilityProbeResult,
  StorageObjectLockPolicy,
  StorageObjectRetention,
  StorageObjectVersion,
} from '@wisecom/atlas-types';
import { probe_bucket_immutability } from '@/adapters/bucket-management/s3-bucket-manager';
import type { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { abort_incomplete_multipart_uploads } from '@/adapters/multipart-uploads/s3-multipart-cleanup';
import { S3MultipartUploadHandle } from '@/adapters/multipart-uploads/s3-multipart-upload-handle';
import { delete_object } from '@/adapters/object-mutations/s3-object-delete';
import {
  ObjectLockModeRejectedError,
  ObjectLockUnsupportedError,
  ObjectLockVersioningDisabledError,
} from '@/adapters/object-lock/object-lock.errors';
import {
  read_object_retention,
  set_object_retention,
} from '@/adapters/object-lock/s3-object-retention';
import { is_backend_mode_rejection } from '@/adapters/error-classification/s3-error-classifier';
import { copy_object_server_side } from '@/adapters/object-mutations/s3-large-copy';
import { list_object_keys, list_object_key_pages } from '@/adapters/listing/s3-object-key-listing';
import {
  list_object_version_pages,
  list_object_versions,
} from '@/adapters/listing/s3-object-version-listing';
import { read_whole_object } from '@/adapters/response-body/whole-object-read';
import { S3BatchDeleter } from '@/adapters/object-mutations/s3-batch-delete';
import { is_conditional_put, send_put_object } from '@/adapters/object-mutations/s3-object-put';
import { require_conditional_writes } from '@/adapters/conditional-writes/conditional-write-guard';
import {
  STORAGE_LEASE_POLICY,
  type ConditionalWritePolicy,
} from '@/adapters/conditional-writes/conditional-write-policy';
import { put_with_checked_condition } from '@/adapters/conditional-writes/checked-conditional-put';
import {
  probe_conditional_writes,
  run_conditional_write_probe,
  type ConditionalWriteProbeTarget,
} from '@/adapters/conditional-writes/s3-conditional-write-probe';

/**
 * S3-backed ObjectStorage scoped to a single bucket.
 * Not injectable -- created by TenantContextFactory per tenant.
 */
export class S3ObjectStorage implements ObjectStorage {
  private readonly _batch_deleter: S3BatchDeleter;

  constructor(
    private readonly _client: S3Client,
    private readonly _bucket: string,
    private readonly _buckets: BucketCache,
    private readonly _policy: ConditionalWritePolicy = STORAGE_LEASE_POLICY,
  ) {
    this._batch_deleter = new S3BatchDeleter(_client, _bucket, (target) =>
      target.version_id === undefined
        ? this.delete(target.key)
        : this.delete_version(target.key, target.version_id),
    );
  }

  /**
   * Uploads data with a Content-MD5 header for transport integrity verification. By default a
   * conditional write first confirms, once per bucket and process, that the backend enforces
   * conditions. In an opt-in writer-exclusion mode Atlas checks the condition itself and sends
   * none (issue #974), so every create-only and compare-and-swap write takes the same path.
   *
   * @throws ConditionalWritesNotEnforcedError on a conditional write to a backend that ignores it.
   * @throws PreconditionFailedError when the condition fails.
   */
  async put(
    key: string,
    data: Buffer,
    metadata?: Record<string, string>,
    object_lock_policy?: StorageObjectLockPolicy,
    if_match?: string,
    if_none_match?: boolean,
  ): Promise<void> {
    await this.validate_object_lock_policy(object_lock_policy);
    const request = { key, data, metadata, object_lock_policy, if_match, if_none_match };
    if (is_conditional_put(request) && this._policy.emulates_conditions()) {
      await put_with_checked_condition(
        this._client,
        this._bucket,
        request,
        this._policy.key_serializer,
      );
      return;
    }
    if (is_conditional_put(request)) {
      await require_conditional_writes(this._bucket, this._buckets, () =>
        run_conditional_write_probe(this.unguarded_probe_target()),
      );
    }
    await send_put_object(this._client, this._bucket, request);
  }

  /** Probes this bucket's conditional-write rules without the cache, for `storage-check`. */
  async check_conditional_writes(): Promise<StorageConditionalWriteCheck> {
    return probe_conditional_writes(this.unguarded_probe_target());
  }

  /** Probes bucket-level immutability readiness. */
  async probe_immutability(
    request: StorageImmutabilityProbeRequest = {},
  ): Promise<StorageImmutabilityProbeResult> {
    return probe_bucket_immutability(this._client, this._bucket, this._buckets, request);
  }

  /** Downloads the full object and returns it as a Buffer. */
  async get(key: string): Promise<Buffer> {
    const { data } = await read_whole_object(this._client, { Bucket: this._bucket, Key: key });
    if (!data) throw new Error(`Empty response body for key ${key}`);
    return data;
  }

  /** Reads one specific version of an object. */
  async get_version(key: string, version_id: string): Promise<Buffer> {
    const { data } = await read_whole_object(this._client, {
      Bucket: this._bucket,
      Key: key,
      VersionId: version_id,
    });
    if (!data) throw new Error(`Empty response body for key ${key} version ${version_id}`);
    return data;
  }

  /**
   * Returns a readable stream for an object. A body that stalls or breaks off fails the stream with
   * `StorageUnavailableError`. It is not retried: the consumer already has part of the object.
   */
  async get_stream(key: string): Promise<NodeJS.ReadableStream> {
    const response = await this._client.send(
      new GetObjectCommand({ Bucket: this._bucket, Key: key }),
    );
    const stream = response.Body;
    if (!stream) throw new Error(`Empty response body for key ${key}`);
    return stream as unknown as NodeJS.ReadableStream;
  }

  /** Downloads an object along with its ETag for subsequent conditional writes. */
  async get_with_etag(key: string): Promise<ObjectStorageEtagResult> {
    const { data, etag = '' } = await read_whole_object(this._client, {
      Bucket: this._bucket,
      Key: key,
    });
    if (!data) throw new Error(`Empty response body for key ${key}`);
    return { data, etag };
  }

  /** Removes a single object. @throws ObjectLockRetainedError when retention refuses the delete. */
  delete(key: string): Promise<void> {
    return delete_object(this._client, this._bucket, key);
  }

  /**
   * Removes a specific object version (or delete marker) by version id.
   *
   * @throws ObjectLockRetainedError when retention or a legal hold refuses the delete.
   */
  delete_version(key: string, version_id: string): Promise<void> {
    return delete_object(this._client, this._bucket, key, version_id);
  }

  /**
   * Deletes up to 1,000 objects or versions with one `DeleteObjects` request, mapping each key's
   * error onto retained or failed. A backend that refuses the bulk request gets one delete per
   * target from then on.
   */
  delete_batch(targets: readonly StorageDeleteTarget[]): Promise<StorageDeleteOutcome[]> {
    return this._batch_deleter.delete_batch(targets);
  }

  /** Returns true if the object exists (HEAD request). */
  async exists(key: string): Promise<boolean> {
    try {
      await this._client.send(new HeadObjectCommand({ Bucket: this._bucket, Key: key }));
      return true;
    } catch (err) {
      const code = (err as { name?: string }).name;
      if (code === 'NotFound' || code === 'NoSuchKey') return false;
      throw err;
    }
  }

  /** Lists keys sharing the given prefix; `limit` stops enumeration early. */
  async list(prefix: string, limit?: number): Promise<string[]> {
    return this.collect_keys(prefix, () => true, limit);
  }

  /** Streams keys and, when a delimiter is supplied, immediate child prefixes. */
  list_key_pages(prefix: string, delimiter?: string): AsyncIterable<StorageKeyPage> {
    return list_object_key_pages(this._client, this._bucket, prefix, delimiter);
  }

  /**
   * Lists keys under the prefix last modified before `older_than`.
   *
   * An object with no reported timestamp cannot be shown to be abandoned, so it stays.
   */
  async list_stale(prefix: string, older_than: Date): Promise<string[]> {
    return this.collect_keys(
      prefix,
      (last_modified) => last_modified !== undefined && last_modified < older_than,
    );
  }

  /** One paginated walk; the two listings differ only in what they keep and when they stop. */
  private collect_keys(
    prefix: string,
    keep: (last_modified: Date | undefined) => boolean,
    limit?: number,
  ): Promise<string[]> {
    return list_object_keys(this._client, this._bucket, { prefix, keep, limit });
  }

  /** Lists all object versions and delete markers under a prefix. */
  async list_versions(prefix: string): Promise<StorageObjectVersion[]> {
    return list_object_versions(this._client, this._bucket, prefix);
  }

  /** Yields the versions and delete markers under a prefix one listing page at a time. */
  list_version_pages(prefix: string): AsyncIterable<StorageObjectVersion[]> {
    return list_object_version_pages(this._client, this._bucket, prefix);
  }

  /** Reads the retention of an object's current version; undefined when it carries none. */
  read_retention(key: string): Promise<StorageObjectRetention | undefined> {
    return read_object_retention(this._client, this._bucket, key);
  }

  /** Sets the retention of an object's current version, without a governance bypass. */
  set_retention(key: string, retention: StorageObjectRetention): Promise<void> {
    return set_object_retention(this._client, this._bucket, key, retention);
  }

  /** Starts a multipart upload with optional metadata and object lock. */
  async begin_multipart_upload(
    key: string,
    metadata?: Record<string, string>,
    object_lock_policy?: StorageObjectLockPolicy,
  ): Promise<MultipartUploadHandle> {
    await this.validate_object_lock_policy(object_lock_policy);
    try {
      const response = await this._client.send(
        new CreateMultipartUploadCommand({
          Bucket: this._bucket,
          Key: key,
          Metadata: metadata,
          ObjectLockMode: object_lock_policy?.mode,
          ObjectLockRetainUntilDate: object_lock_policy?.retain_until
            ? new Date(object_lock_policy.retain_until)
            : undefined,
        }),
      );
      if (!response.UploadId) throw new StorageError('CreateMultipartUpload returned no UploadId');
      return new S3MultipartUploadHandle(this._client, this._bucket, key, response.UploadId);
    } catch (err) {
      if (is_backend_mode_rejection(err, object_lock_policy?.mode)) {
        throw new ObjectLockModeRejectedError(
          this._bucket,
          object_lock_policy?.mode ?? 'UNKNOWN',
          err,
        );
      }
      throw err;
    }
  }

  /**
   * Copies an object server-side within this bucket.
   *
   * A single `CopyObject` is limited to a 5 GB source, which is smaller than the objects the
   * multipart upload path accepts, so promotion used to fail on a large file after its bytes were
   * already uploaded. The source size decides the request: anything above the limit is copied as
   * ranged `UploadPartCopy` parts instead (issue #346).
   */
  async copy(
    source_key: string,
    dest_key: string,
    metadata?: Record<string, string>,
    object_lock_policy?: StorageObjectLockPolicy,
  ): Promise<void> {
    await this.validate_object_lock_policy(object_lock_policy);
    try {
      await copy_object_server_side(this._client, {
        bucket: this._bucket,
        source_key,
        dest_key,
        metadata,
        object_lock_policy,
      });
    } catch (err) {
      if (is_backend_mode_rejection(err, object_lock_policy?.mode)) {
        throw new ObjectLockModeRejectedError(
          this._bucket,
          object_lock_policy?.mode ?? 'UNKNOWN',
          err,
        );
      }
      throw err;
    }
  }

  /** Lists and aborts incomplete multipart uploads under {@link prefix}; returns count aborted. */
  async abort_incomplete_uploads(prefix: string, older_than: Date): Promise<number> {
    const swept = await abort_incomplete_multipart_uploads(
      this._client,
      this._bucket,
      prefix,
      older_than,
    );
    return swept.aborted;
  }

  /** This bucket's storage calls with puts that skip the guard, which would await the probe. */
  private unguarded_probe_target(): ConditionalWriteProbeTarget {
    return {
      put: async (
        key,
        data,
        metadata,
        object_lock_policy,
        if_match,
        if_none_match,
      ): Promise<void> => {
        await send_put_object(this._client, this._bucket, {
          key,
          data,
          metadata,
          object_lock_policy,
          if_match,
          if_none_match,
        });
      },
      get_with_etag: (key) => this.get_with_etag(key),
      delete: (key) => this.delete(key),
      list_versions: (prefix) => this.list_versions(prefix),
      delete_version: (key, version_id) => this.delete_version(key, version_id),
    };
  }

  /** Rejects unless the bucket can honour the policy; a policy without `retain_until` passes. */
  async validate_object_lock_policy(policy?: StorageObjectLockPolicy): Promise<void> {
    if (!policy || !policy.retain_until) return;
    const probe = await this.probe_immutability({ mode: policy.mode });
    if (!probe.versioning_enabled) throw new ObjectLockVersioningDisabledError(this._bucket);
    if (!probe.object_lock_enabled) throw new ObjectLockUnsupportedError(this._bucket);
    if (!probe.mode_supported)
      throw new ObjectLockModeRejectedError(this._bucket, policy.mode ?? 'UNKNOWN');
  }
}
