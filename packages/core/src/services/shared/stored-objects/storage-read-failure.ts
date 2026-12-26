import { UnreadableContentError, type TenantContext } from '@wisecom/atlas-types';
import { classify_stored_read_failure } from '@/services/shared/stored-objects/stored-read-failure';
import { logger } from '@/utils/logger';

/**
 * Marks an error as a failure of storage at the place where a restore reads the stored bytes
 * (issues #1225, #1230).
 *
 * A restore handles the errors of one item in one catch, which meets storage and Microsoft Graph
 * errors alike, and a dropped connection is a bare `ECONNRESET` from either. Only the read knows
 * which it was. The marker stays inside a restore: the run rejects with `storage_error`.
 */
export class StorageReadFailure extends Error {
  constructor(readonly storage_error: unknown) {
    super('Storage failed while a stored object was read', { cause: storage_error });
  }
}

/** The storage failure in `err` or its causes, if there is one. */
export function find_storage_read_failure(err: unknown): StorageReadFailure | undefined {
  const seen = new Set<Error>();
  for (let link = err; link instanceof Error && !seen.has(link); link = link.cause) {
    if (link instanceof StorageReadFailure) return link;
    seen.add(link);
  }
  return undefined;
}

/** Rethrows the storage failure in `err` or its causes. Returns when there is none. */
export function throw_if_storage_read_failed(err: unknown): void {
  const failure = find_storage_read_failure(err);
  if (failure !== undefined) throw failure;
}

/**
 * Reads and decrypts one content object for a restore. A failure of storage throws a
 * `StorageReadFailure`, since every later item would meet it too. Damage to this object keeps its
 * own error, which the restore records for the item.
 */
export async function read_content_to_restore(
  ctx: TenantContext,
  storage_key: string,
): Promise<Buffer> {
  let ciphertext: Buffer;
  try {
    ciphertext = await ctx.storage.get(storage_key);
  } catch (err) {
    const failure = classify_stored_read_failure(err);
    throw failure instanceof UnreadableContentError ? err : new StorageReadFailure(failure);
  }
  return ctx.decrypt(ciphertext, storage_key);
}

/**
 * Ends a restore on a storage failure: logs what it had restored, such as `2 file(s)`, then throws
 * the storage error.
 */
export function stop_restore_on_storage_failure(
  restore_label: string,
  restored: string,
  failure: StorageReadFailure,
): never {
  logger.warn(
    `${restore_label} restore stopped after ${restored} restored: ` +
      'the backup storage could not be read.',
  );
  throw failure.storage_error;
}
