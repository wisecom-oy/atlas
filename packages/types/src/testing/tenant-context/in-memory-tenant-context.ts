import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  type DecipherGCM,
  type Hmac,
} from 'node:crypto';
import { Readable } from 'node:stream';
import type {
  ObjectStorage,
  ObjectStorageEtagResult,
  StorageObjectLockPolicy,
  StorageObjectRetention,
  TenantContext,
} from '@/index';

/** An in-memory bucket plus the handle a test reads and writes it through. */
export interface InMemoryTenantContext {
  readonly ctx: TenantContext;
  /** Every stored key, sorted. */
  readonly keys: () => string[];
  /** The object as stored (ciphertext for encrypted objects), or undefined when absent. */
  readonly raw: (key: string) => Buffer | undefined;
  /** Overwrites or creates an object with raw bytes, bypassing encryption, to simulate damage. */
  readonly set_raw: (key: string, data: Buffer) => void;
  /** Removes an object, to simulate a missing shard or index. */
  readonly remove: (key: string) => void;
  /** The Object Lock retention the object carries, or undefined when it has none. */
  readonly retention_of: (key: string) => StorageObjectRetention | undefined;
  /** Number of `destroy` calls on `ctx`. */
  readonly destroyed: () => number;
}

/** One stored object: its bytes, ETag and when it was last written, read from `Date.now()`. */
interface StoredObject {
  readonly body: Buffer;
  readonly etag: string;
  readonly last_modified: Date;
  readonly retention: StorageObjectRetention | undefined;
}

/** Stores the bytes under the key, stamped with the current time as S3 would. */
function store(
  bucket: Bucket,
  key: string,
  data: Buffer,
  { mode, retain_until }: StorageObjectLockPolicy = {},
): void {
  bucket.data.set(key, {
    body: Buffer.from(data),
    etag: etag_of(data),
    last_modified: new Date(),
    retention: mode && retain_until ? { mode, retain_until: new Date(retain_until) } : undefined,
  });
}

/** Changes a lock as S3 does without a governance bypass: one in force only gets longer. */
function relock(bucket: Bucket, key: string, retention: StorageObjectRetention): void {
  const stored = bucket.data.get(key);
  if (!stored) throw no_such_key(key);
  const current = stored.retention;
  const in_force = current !== undefined && current.retain_until.getTime() > Date.now();
  if (
    in_force &&
    (retention.mode !== current.mode || retention.retain_until < current.retain_until)
  ) {
    throw new Error(`Object is WORM protected and cannot be overwritten: ${key}`);
  }
  bucket.data.set(key, { ...stored, retention });
}

/** Stored-object key-value map with ETags, shared by every method of one harness. */
interface Bucket {
  readonly data: Map<string, StoredObject>;
}

/** Storage error shaped the way S3 reports a missing key, so `is_absent_object_error` matches. */
function no_such_key(key: string): Error {
  const err = new Error(`NoSuchKey: ${key}`);
  err.name = 'NoSuchKey';
  return err;
}

/** Storage error for a failed conditional write (HTTP 412). */
function precondition_failed(key: string): Error {
  const err = new Error(`PreconditionFailed: ${key}`);
  err.name = 'PreconditionFailed';
  return err;
}

function etag_of(body: Buffer): string {
  return `"${randomBytes(8).toString('hex')}-${body.length}"`;
}

/** Builds the storage half of the harness, honouring `if_match` and `if_none_match`. */
function build_storage(bucket: Bucket): ObjectStorage {
  const read = (key: string): StoredObject => {
    const stored = bucket.data.get(key);
    if (!stored) throw no_such_key(key);
    return stored;
  };
  const storage = {
    async put(
      key: string,
      data: Buffer,
      _metadata?: Record<string, string>,
      object_lock_policy?: StorageObjectLockPolicy,
      if_match?: string,
      if_none_match?: boolean,
    ): Promise<void> {
      const current = bucket.data.get(key);
      if (if_none_match && current) throw precondition_failed(key);
      if (if_match !== undefined && current?.etag !== if_match) throw precondition_failed(key);
      store(bucket, key, data, object_lock_policy);
    },
    async get(key: string): Promise<Buffer> {
      return Buffer.from(read(key).body);
    },
    async get_with_etag(key: string): Promise<ObjectStorageEtagResult> {
      const stored = read(key);
      return { data: Buffer.from(stored.body), etag: stored.etag };
    },
    async get_stream(key: string): Promise<NodeJS.ReadableStream> {
      return Readable.from([Buffer.from(read(key).body)]);
    },
    async delete(key: string): Promise<void> {
      bucket.data.delete(key);
    },
    async exists(key: string): Promise<boolean> {
      return bucket.data.has(key);
    },
    async list(prefix: string, limit?: number): Promise<string[]> {
      const keys = [...bucket.data.keys()].filter((key) => key.startsWith(prefix)).sort();
      return limit === undefined ? keys : keys.slice(0, limit);
    },
    /** Lists keys last written before `older_than`; fake the clock to age them. */
    async list_stale(prefix: string, older_than: Date): Promise<string[]> {
      return [...bucket.data.entries()]
        .filter(([key, stored]) => key.startsWith(prefix) && stored.last_modified < older_than)
        .map(([key]) => key)
        .sort();
    },
    async copy(
      source_key: string,
      dest_key: string,
      _metadata?: Record<string, string>,
      object_lock_policy?: StorageObjectLockPolicy,
    ): Promise<void> {
      store(bucket, dest_key, read(source_key).body, object_lock_policy);
    },
    async read_retention(key: string): Promise<StorageObjectRetention | undefined> {
      return read(key).retention;
    },
    async set_retention(key: string, retention: StorageObjectRetention): Promise<void> {
      relock(bucket, key, retention);
    },
    /** An unversioned bucket lists no versions, so a version sweep falls back to the keys. */
    async list_versions(): Promise<[]> {
      return [];
    },
    /** Multipart uploads are not supported, so none is ever left incomplete. */
    async abort_incomplete_uploads(): Promise<number> {
      return 0;
    },
    /** Accepts every policy, as a lock-capable bucket would, so a run can attach retention. */
    async validate_object_lock_policy(): Promise<void> {},
  };
  return storage as unknown as ObjectStorage;
}

/**
 * Builds a TenantContext over an in-memory bucket with real AES-256-GCM encryption. Each object is
 * bound to its storage key as AAD, so moving a ciphertext to another key fails to decrypt, the same
 * guarantee the production context gives (issue #350). Methods outside the Teams paths throw.
 */
export function in_memory_tenant_context(tenant_id = 'tenant-test'): InMemoryTenantContext {
  const bucket: Bucket = { data: new Map() };
  const key = randomBytes(32);
  const hmac_key = randomBytes(32);
  let destroyed = 0;

  const encrypt = (data: Buffer, storage_key: string): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(storage_key, 'utf-8'));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  };

  const create_decipher = (iv: Buffer, auth_tag: Buffer, storage_key: string): DecipherGCM => {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(storage_key, 'utf-8'));
    decipher.setAuthTag(auth_tag);
    return decipher;
  };

  const decrypt = (payload: Buffer, storage_key: string): Buffer => {
    const decipher = create_decipher(
      payload.subarray(0, 12),
      payload.subarray(12, 28),
      storage_key,
    );
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]);
  };

  const ctx = {
    tenant_id,
    storage: build_storage(bucket),
    encrypt,
    decrypt,
    create_cipher: () => {
      throw new Error('in_memory_tenant_context: streaming cipher is not supported');
    },
    create_decipher,
    create_content_hmac: (): Hmac => createHmac('sha256', hmac_key),
    destroy: () => {
      destroyed++;
    },
  } as unknown as TenantContext;

  return {
    ctx,
    keys: () => [...bucket.data.keys()].sort(),
    raw: (key: string): Buffer | undefined => bucket.data.get(key)?.body,
    set_raw: (key: string, data: Buffer): void => {
      store(bucket, key, data);
    },
    remove: (key: string): void => {
      bucket.data.delete(key);
    },
    retention_of: (key: string): StorageObjectRetention | undefined =>
      bucket.data.get(key)?.retention,
    destroyed: () => destroyed,
  };
}
