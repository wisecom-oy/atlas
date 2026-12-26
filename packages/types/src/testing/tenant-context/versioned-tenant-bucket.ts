import { Readable } from 'node:stream';
import type { ObjectStorage } from '@/ports/storage/object-storage.port';
import type { TenantContext, TenantContextFactory } from '@/ports/tenant/context.port';
import { crash_after_writes } from '@/testing/object-storage/crash-after-writes';
import { in_memory_versioned_storage } from '@/testing/object-storage/in-memory-versioned-storage';
import { in_memory_tenant_context } from '@/testing/tenant-context/in-memory-tenant-context';

/** A versioned, lock-capable tenant bucket for tests that erase an owner and back it up again. */
export interface VersionedTenantBucket {
  /** Serves every context kind over the same bucket. */
  readonly factory: TenantContextFactory;
  /** A context that never crashes, for reading the bucket back. */
  readonly ctx: TenantContext;
  readonly storage: ObjectStorage;
  /**
   * Runs `backup`, then locks every version it left behind outside `_meta/`, as a run with
   * retention does. `refusal` is the error a delete of a locked version throws.
   */
  readonly retain_run: <T>(refusal: Error, backup: () => Promise<T>) => Promise<T>;
  /**
   * Runs `operation` and kills it at write number `crash_at`, counting from 0. Returns the number
   * of writes that went through and whether the operation finished before the kill.
   */
  readonly kill_at: (
    crash_at: number,
    operation: () => Promise<unknown>,
  ) => Promise<{ readonly writes: number; readonly finished: boolean }>;
}

/** Builds the bucket. Objects are encrypted and bound to their key, as production stores them. */
export function versioned_tenant_bucket(tenant_id = 'tenant-test'): VersionedTenantBucket {
  const bucket = in_memory_versioned_storage();
  const storage = Object.assign(bucket.storage, {
    get_stream: async (key: string): Promise<NodeJS.ReadableStream> =>
      Readable.from([await bucket.storage.get(key)]),
    list_stale: async (): Promise<string[]> => [],
    abort_incomplete_uploads: async (): Promise<number> => 0,
    validate_object_lock_policy: async (): Promise<void> => undefined,
  }) as ObjectStorage;
  const base = in_memory_tenant_context(tenant_id).ctx;
  const ctx: TenantContext = { ...base, storage };
  let active = storage;
  const open = async (): Promise<TenantContext> => ({ ...base, storage: active });
  const version_ids = async (): Promise<string[]> =>
    (await storage.list_versions(''))
      .filter((version) => !version.key.includes('_meta/'))
      .map((version) => version.version_id);
  return {
    factory: { create: open, create_readonly: open, create_storage_only: open },
    ctx,
    storage,
    retain_run: async (refusal, backup): Promise<Awaited<ReturnType<typeof backup>>> => {
      const before = new Set(await version_ids());
      const result = await backup();
      for (const id of await version_ids()) if (!before.has(id)) bucket.lock(id, refusal);
      return result;
    },
    kill_at: async (crash_at, operation): Promise<{ writes: number; finished: boolean }> => {
      const crashing = crash_after_writes(storage, crash_at);
      active = crashing.storage;
      try {
        await operation();
        // A sweep counts a refused delete instead of throwing, so the count decides.
        return { writes: crashing.writes(), finished: crashing.writes() < crash_at };
      } catch {
        return { writes: crashing.writes(), finished: false };
      } finally {
        active = storage;
      }
    },
  };
}
