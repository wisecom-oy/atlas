import type {
  ManifestObjectLockPolicy,
  MultipartUploadHandle,
  ObjectLockRequest,
  ObjectStorage,
  ObjectStorageEtagResult,
  StorageImmutabilityProbeRequest,
  StorageImmutabilityProbeResult,
  StorageObjectLockMode,
  StorageObjectLockPolicy,
  StorageObjectVersion,
  TenantContext,
} from '@wisecom/atlas-types';
import { ConfigError } from '@wisecom/atlas-types';
import {
  compute_retain_until_utc,
  compute_stepped_retain_until_utc,
} from '@/services/shared/object-lock/object-lock-policy';
import { build_manifest_object_lock_policy } from '@/services/shared/object-lock/manifest-object-lock';

/**
 * Policy the staging multipart upload passes to opt out of the run's lock, compared by identity.
 *
 * A staging object is copied to its content-addressed key and deleted, so a lock on it only keeps a
 * second locked copy of every large file for the whole retention period (#556). The canonical copy
 * carries the lock. {@link ObjectLockingStorage} honours this value on `begin_multipart_upload`
 * only; a put or copy that passes it still gets the run's policy. An undecorated storage reads it
 * as a policy without `retain_until`, which writes no lock.
 */
export const UNLOCKED_STAGING_UPLOAD: StorageObjectLockPolicy = Object.freeze({});

/**
 * Policy a put of run state passes to opt out of the run's lock, compared by identity.
 *
 * Cursors, checkpoints, snapshot summary indexes and latest pointers are replaced on every run.
 * Object Lock never stops a new version from becoming current, so a lock on them protects nothing:
 * it only keeps every superseded version until it expires, out of reach of the noncurrent-version
 * lifecycle rule (#919). {@link ObjectLockingStorage} honours this value on `put` only; a copy or
 * multipart upload that passes it still gets the run's policy. An undecorated storage reads it as
 * a policy without `retain_until`, which writes no lock.
 */
export const UNLOCKED_STATE_WRITE: StorageObjectLockPolicy = Object.freeze({});

/** What a run that extends retention locks reused objects with, and what needs no look. */
export interface RetentionExtension {
  readonly policy: { readonly mode: StorageObjectLockMode; readonly retain_until: string };
  /** Keys this run itself wrote with that policy. Grows while the run writes. */
  readonly locked_keys: ReadonlySet<string>;
}

/** A run's storage context with its Object Lock policy, and that policy as its manifest records it. */
export interface RunRetention {
  readonly ctx: TenantContext;
  /** Absent when the run requested no retention, so its manifest records no `object_lock`. */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  /** Present when the run also extends the retention of the objects its snapshot reuses. */
  readonly extension?: RetentionExtension | undefined;
}

/**
 * Returns a context whose writes all carry the run's Object Lock policy, or `ctx` unchanged when no
 * retention was requested. Rejects before anything is written when the bucket cannot lock.
 *
 * Replaces bucket default retention for drive backups (#551). A bucket default is shared by every
 * run on the tenant, so two concurrent runs with different retention overwrote each other's
 * setting and one run's files were locked for the other's period. A policy carried by the run's
 * own context reaches every object it writes and nothing it does not.
 */
export async function attach_run_retention(
  ctx: TenantContext,
  request: ObjectLockRequest | undefined,
): Promise<TenantContext> {
  return (await apply_run_retention(ctx, request)).ctx;
}

/**
 * {@link attach_run_retention}, also returning the policy it applied as the run's manifest records
 * it, so a snapshot can report the mode and retain-until instant its objects carry (#975).
 */
export async function apply_run_retention(
  ctx: TenantContext,
  request: ObjectLockRequest | undefined,
): Promise<RunRetention> {
  const extends_retention = request?.extend_retention === true;
  if (extends_retention) require_retention_extension(ctx.storage, request);
  if (!request?.retention_days) return { ctx };
  const compute_retain_until = extends_retention
    ? compute_stepped_retain_until_utc
    : compute_retain_until_utc;
  const policy = {
    mode: request.mode ?? ('GOVERNANCE' as const),
    retain_until: compute_retain_until(request.retention_days),
  };
  await ctx.storage.validate_object_lock_policy(policy);
  const locked_keys = extends_retention ? new Set<string>() : undefined;
  return {
    ctx: { ...ctx, storage: new ObjectLockingStorage(ctx.storage, policy, locked_keys) },
    object_lock: build_manifest_object_lock_policy(request, policy),
    ...(locked_keys && { extension: { policy, locked_keys } }),
  };
}

/** Refuses a request to extend retention that could not be carried out, before anything is read. */
function require_retention_extension(storage: ObjectStorage, request: ObjectLockRequest): void {
  if (!request.retention_days) {
    throw new ConfigError('Extending retention needs a retention period (retention_days)');
  }
  if (storage.read_retention === undefined || storage.set_retention === undefined) {
    throw new ConfigError('This storage cannot extend the retention of stored objects');
  }
}

/**
 * Storage decorator that applies one Object Lock policy to every object it creates: puts, copies
 * and multipart uploads. A caller that passes its own policy keeps it, except the two opt-outs:
 * {@link UNLOCKED_STAGING_UPLOAD} only unlocks a multipart upload and {@link UNLOCKED_STATE_WRITE}
 * only unlocks a put. Reads and deletes pass through unchanged.
 */
export class ObjectLockingStorage implements ObjectStorage {
  constructor(
    private readonly _inner: ObjectStorage,
    private readonly _policy: StorageObjectLockPolicy,
    /** Collects the keys written with the run's retention, when the run extends retention. */
    private readonly _locked_keys?: Set<string>,
  ) {}

  /** Writes with the run's policy unless the caller supplied one; the state opt-out locks nothing. */
  async put(
    key: string,
    data: Buffer,
    metadata?: Record<string, string>,
    object_lock_policy?: StorageObjectLockPolicy,
    if_match?: string,
    if_none_match?: boolean,
  ): Promise<void> {
    if (object_lock_policy === UNLOCKED_STATE_WRITE) {
      return this._inner.put(key, data, metadata, undefined, if_match, if_none_match);
    }
    const policy = this.resolvePolicy(object_lock_policy);
    await this._inner.put(key, data, metadata, policy, if_match, if_none_match);
    this.note_locked(key, policy);
  }

  /**
   * Starts a multipart upload with the run's policy unless the caller supplied one. The staging
   * opt-out starts it without a lock.
   */
  begin_multipart_upload(
    key: string,
    metadata?: Record<string, string>,
    object_lock_policy?: StorageObjectLockPolicy,
  ): Promise<MultipartUploadHandle> {
    if (object_lock_policy === UNLOCKED_STAGING_UPLOAD) {
      return this._inner.begin_multipart_upload(key, metadata);
    }
    return this._inner.begin_multipart_upload(
      key,
      metadata,
      this.resolvePolicy(object_lock_policy),
    );
  }

  /** Copies with the run's policy unless the caller supplied one. */
  async copy(
    source_key: string,
    dest_key: string,
    metadata?: Record<string, string>,
    object_lock_policy?: StorageObjectLockPolicy,
  ): Promise<void> {
    const policy = this.resolvePolicy(object_lock_policy);
    await this._inner.copy(source_key, dest_key, metadata, policy);
    this.note_locked(dest_key, policy);
  }

  private note_locked(key: string, policy: StorageObjectLockPolicy): void {
    if (policy.retain_until === this._policy.retain_until) this._locked_keys?.add(key);
  }

  /** Reads an object. */
  get(key: string): Promise<Buffer> {
    return this._inner.get(key);
  }

  /** Reads an object with its ETag. */
  get_with_etag(key: string): Promise<ObjectStorageEtagResult> {
    return this._inner.get_with_etag(key);
  }

  /** Streams an object. */
  get_stream(key: string): Promise<NodeJS.ReadableStream> {
    return this._inner.get_stream(key);
  }

  /** Removes an object. */
  delete(key: string): Promise<void> {
    return this._inner.delete(key);
  }

  /** Reports whether a key exists. */
  exists(key: string): Promise<boolean> {
    return this._inner.exists(key);
  }

  /** Lists keys under a prefix. */
  list(prefix: string, limit?: number): Promise<string[]> {
    return this._inner.list(prefix, limit);
  }

  /** Pages through live keys when the wrapped storage can. */
  get list_key_pages(): ObjectStorage['list_key_pages'] {
    return this._inner.list_key_pages?.bind(this._inner);
  }

  /** Lists object versions under a prefix. */
  list_versions(prefix: string): Promise<StorageObjectVersion[]> {
    return this._inner.list_versions(prefix);
  }

  /** Deletes one object version. */
  delete_version(key: string, version_id: string): Promise<void> {
    return this._inner.delete_version(key, version_id);
  }

  /** Pages through object versions, when the wrapped storage can. */
  get list_version_pages(): ObjectStorage['list_version_pages'] {
    return this._inner.list_version_pages?.bind(this._inner);
  }

  /** Deletes a batch of objects or versions, when the wrapped storage can. */
  get delete_batch(): ObjectStorage['delete_batch'] {
    return this._inner.delete_batch?.bind(this._inner);
  }

  /** Reads one object version, when the wrapped storage can. */
  get get_version(): ObjectStorage['get_version'] {
    return this._inner.get_version?.bind(this._inner);
  }

  /** Reads an object's retention, when the wrapped storage can. */
  get read_retention(): ObjectStorage['read_retention'] {
    return this._inner.read_retention?.bind(this._inner);
  }

  /** Sets an object's retention, when the wrapped storage can. */
  get set_retention(): ObjectStorage['set_retention'] {
    return this._inner.set_retention?.bind(this._inner);
  }

  /** Probes bucket immutability readiness. */
  probe_immutability(
    request?: StorageImmutabilityProbeRequest,
  ): Promise<StorageImmutabilityProbeResult> {
    return this._inner.probe_immutability(request);
  }

  /** Rejects unless the bucket can honour `policy`. */
  validate_object_lock_policy(policy: StorageObjectLockPolicy): Promise<void> {
    return this._inner.validate_object_lock_policy(policy);
  }

  /**
   * Picks the caller's policy, or the run's when none was given or an opt-out was. An opt-out the
   * operation does not honour falls back to the lock, so a misplaced one never unlocks backup data.
   */
  private resolvePolicy(object_lock_policy?: StorageObjectLockPolicy): StorageObjectLockPolicy {
    if (!object_lock_policy || is_opt_out(object_lock_policy)) return this._policy;
    return object_lock_policy;
  }

  /** Lists keys under a prefix last modified before `older_than`. */
  list_stale(prefix: string, older_than: Date): Promise<string[]> {
    return this._inner.list_stale(prefix, older_than);
  }

  /** Aborts incomplete multipart uploads under a prefix older than `older_than`. */
  abort_incomplete_uploads(prefix: string, older_than: Date): Promise<number> {
    return this._inner.abort_incomplete_uploads(prefix, older_than);
  }
}

/** Whether the policy is one of the identity-compared opt-outs rather than a real policy. */
function is_opt_out(policy: StorageObjectLockPolicy): boolean {
  return policy === UNLOCKED_STAGING_UPLOAD || policy === UNLOCKED_STATE_WRITE;
}
