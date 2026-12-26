import { randomBytes } from 'node:crypto';
import type {
  ObjectStorage,
  ObjectStorageEtagResult,
  StorageObjectLockPolicy,
  StorageObjectVersion,
} from '@/index';

interface StoredVersion {
  readonly version_id: string;
  readonly body: Buffer;
  readonly etag: string;
  readonly is_delete_marker?: boolean;
}

/** A versioned in-memory bucket, for code that reads, lists or deletes object versions. */
export interface InMemoryVersionedStorage {
  readonly storage: ObjectStorage;
  /** Every version of `key`, oldest first, delete markers left out. */
  readonly versions: (key: string) => readonly { version_id: string; body: Buffer }[];
  /**
   * Makes `delete_version` of this version throw `refusal`, the way a retention refuses it. The
   * caller supplies the error, so it is the class the code under test imports.
   */
  readonly lock: (version_id: string, refusal: Error) => void;
}

export interface InMemoryVersionedStorageOptions {
  /** Leave `get_version` off, as an adapter that cannot read versions would. */
  readonly without_get_version?: boolean;
  /** Leave `is_latest` out of listings, as a listing that does not state currency would. */
  readonly without_is_latest?: boolean;
  /** Make a plain delete put a delete marker over the key, as a versioned bucket does. */
  readonly with_delete_markers?: boolean;
}

function no_such_key(key: string): Error {
  return Object.assign(new Error(`NoSuchKey: ${key}`), { name: 'NoSuchKey' });
}

function precondition_failed(key: string): Error {
  return Object.assign(new Error(`PreconditionFailed: ${key}`), { name: 'PreconditionFailed' });
}

/** The bucket's contents, shared by every method group so a put is seen by every read. */
interface VersionedBucketState {
  readonly objects: Map<string, StoredVersion[]>;
  readonly locked: Map<string, Error>;
  /** The number of versions ever written, which names the next one. */
  sequence: number;
}

/**
 * Builds a bucket where every put adds a version and a plain delete removes the key's history,
 * unless `with_delete_markers` is set, honouring `if_match` and `if_none_match` against the current version.
 */
export function in_memory_versioned_storage(
  options: InMemoryVersionedStorageOptions = {},
): InMemoryVersionedStorage {
  const state: VersionedBucketState = { objects: new Map(), locked: new Map(), sequence: 0 };
  const storage = {
    ...build_conditional_put(state),
    ...build_current_version_reads(state),
    ...build_key_listing_and_delete(state, options),
    ...build_version_operations(state, options),
  };

  return {
    storage: storage as unknown as ObjectStorage,
    versions: (key) =>
      (state.objects.get(key) ?? [])
        .filter((v) => !v.is_delete_marker)
        .map((v) => ({ version_id: v.version_id, body: v.body })),
    lock: (version_id, refusal) => state.locked.set(version_id, refusal),
  };
}

/** The current version of `key`, or undefined when the key holds none or a delete marker. */
function current_version(state: VersionedBucketState, key: string): StoredVersion | undefined {
  const latest = state.objects.get(key)?.at(-1);
  return latest?.is_delete_marker ? undefined : latest;
}

/** The current version of `key`, throwing `NoSuchKey` when the key holds none. */
function read_current_version(state: VersionedBucketState, key: string): StoredVersion {
  const found = current_version(state, key);
  if (!found) throw no_such_key(key);
  return found;
}

/** Puts a new version, or a delete marker, over whatever `key` holds. */
function add_version(
  state: VersionedBucketState,
  key: string,
  version: Omit<StoredVersion, 'version_id'>,
): void {
  const added = { ...version, version_id: `v${++state.sequence}` };
  state.objects.set(key, [...(state.objects.get(key) ?? []), added]);
}

/** `put`, which adds a version and honours `if_match` and `if_none_match`. */
function build_conditional_put(state: VersionedBucketState): Pick<ObjectStorage, 'put'> {
  return {
    async put(
      key: string,
      data: Buffer,
      _metadata?: Record<string, string>,
      _policy?: StorageObjectLockPolicy,
      if_match?: string,
      if_none_match?: boolean,
    ): Promise<void> {
      const held = current_version(state, key);
      if (if_none_match && held) throw precondition_failed(key);
      if (if_match !== undefined && held?.etag !== if_match) throw precondition_failed(key);
      add_version(state, key, {
        body: Buffer.from(data),
        etag: `"${randomBytes(8).toString('hex')}"`,
      });
    },
  };
}

/** The reads that see only the current version of a key. */
function build_current_version_reads(
  state: VersionedBucketState,
): Pick<ObjectStorage, 'get' | 'get_with_etag' | 'exists'> {
  return {
    async get(key: string): Promise<Buffer> {
      return Buffer.from(read_current_version(state, key).body);
    },
    async get_with_etag(key: string): Promise<ObjectStorageEtagResult> {
      const found = read_current_version(state, key);
      return { data: Buffer.from(found.body), etag: found.etag };
    },
    async exists(key: string): Promise<boolean> {
      return current_version(state, key) !== undefined;
    },
  };
}

/** Key listing, and the plain delete that removes a key's whole history or marks it deleted. */
function build_key_listing_and_delete(
  state: VersionedBucketState,
  options: InMemoryVersionedStorageOptions,
): Pick<ObjectStorage, 'delete' | 'list'> {
  return {
    async delete(key: string): Promise<void> {
      if (options.with_delete_markers) {
        add_version(state, key, { body: Buffer.alloc(0), etag: '', is_delete_marker: true });
      } else {
        state.objects.delete(key);
      }
    },
    async list(prefix: string, limit?: number): Promise<string[]> {
      const keys = [...state.objects.keys()]
        .filter((k) => k.startsWith(prefix) && current_version(state, k) !== undefined)
        .sort();
      return limit === undefined ? keys : keys.slice(0, limit);
    },
  };
}

/** Version listing, version delete and, unless `options` leaves it off, `get_version`. */
function build_version_operations(
  state: VersionedBucketState,
  options: InMemoryVersionedStorageOptions,
): Pick<ObjectStorage, 'list_versions' | 'delete_version' | 'get_version'> {
  return {
    async list_versions(prefix: string): Promise<StorageObjectVersion[]> {
      const listed: StorageObjectVersion[] = [];
      for (const [key, versions] of state.objects) {
        if (!key.startsWith(prefix)) continue;
        versions.forEach((v, i) => {
          const base = {
            key,
            version_id: v.version_id,
            is_delete_marker: v.is_delete_marker === true,
            ...(v.is_delete_marker ? {} : { size_bytes: v.body.length }),
          };
          const is_latest = i === versions.length - 1;
          listed.push(options.without_is_latest ? base : { ...base, is_latest });
        });
      }
      return listed;
    },
    async delete_version(key: string, version_id: string): Promise<void> {
      const refusal = state.locked.get(version_id);
      if (refusal) throw refusal;
      const remaining = (state.objects.get(key) ?? []).filter((v) => v.version_id !== version_id);
      // A key with no version left is gone, as S3 lists it.
      if (remaining.length === 0) state.objects.delete(key);
      else state.objects.set(key, remaining);
    },
    ...(options.without_get_version
      ? {}
      : {
          async get_version(key: string, version_id: string): Promise<Buffer> {
            const found = state.objects.get(key)?.find((v) => v.version_id === version_id);
            if (!found) throw no_such_key(key);
            return Buffer.from(found.body);
          },
        }),
  };
}
