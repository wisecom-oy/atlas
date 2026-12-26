import type { ObjectStorage, StorageKeyPage } from '@/ports/storage/object-storage.port';

/** The operations a credential with only read and list permission can make. */
const READS = new Set(['get', 'get_with_etag', 'get_stream', 'exists', 'list', 'list_key_pages']);

/** A view of a bucket that refuses every write, as a read-only credential does. */
export interface ReadOnlyStorage {
  readonly storage: ObjectStorage;
  /** Every operation the view refused, in order. Empty means the code under test only read. */
  readonly refused: string[];
  /** Every read made through the view, as `operation key-or-prefix`. */
  readonly reads: string[];
}

/** Hooks a test uses to act between two requests. */
export interface ReadOnlyStorageHooks {
  /** Runs before each read with its number, counting from 1. */
  readonly before_read?: (count: number, operation: string, key: string) => void | Promise<void>;
}

/**
 * Builds the view. Every operation outside {@link READS} rejects with `AccessDenied` and is
 * recorded, one added to the port later included. `list_key_pages` is always there and carries
 * ETags, as S3 storage has it.
 */
export function read_only_storage(
  source: ObjectStorage,
  hooks: ReadOnlyStorageHooks = {},
): ReadOnlyStorage {
  const refused: string[] = [];
  const reads: string[] = [];
  const read = async (operation: string, key: string): Promise<void> => {
    reads.push(`${operation} ${key}`);
    await hooks.before_read?.(reads.length, operation, key);
  };
  const storage = new Proxy(source, {
    get(target, property) {
      const operation = String(property);
      if (!READS.has(operation)) {
        return async (): Promise<never> => {
          refused.push(operation);
          throw Object.assign(new Error(`AccessDenied: ${operation}`), { name: 'AccessDenied' });
        };
      }
      if (operation === 'list_key_pages') {
        return async function* (prefix: string): AsyncGenerator<StorageKeyPage> {
          await read(operation, prefix);
          const keys = [];
          for (const key of await target.list(prefix)) {
            keys.push({ key, etag: (await target.get_with_etag(key)).etag });
          }
          yield { keys, common_prefixes: [] };
        };
      }
      const call = target[operation as 'list'].bind(target);
      return async (key: string, limit?: number): Promise<unknown> => {
        await read(operation, key);
        return call(key, limit);
      };
    },
  });
  return { storage, refused, reads };
}
