import {
  StorageUnavailableError,
  UnreadableContentError,
  type TenantContext,
  type VerificationFailureReason,
} from '@wisecom/atlas-types';
import { DEK_KEY } from '@/services/keys/wrapped-key-path';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';
import { classify_stored_read_failure } from '@/services/shared/stored-objects/stored-read-failure';
import { logger } from '@/utils/logger';

/** What a check found at one stored object. */
export type StoredObjectStatus = 'intact' | VerificationFailureReason;

/**
 * Objects storage may fail to return in a row before the verification ends. More than one, so that
 * a few bad objects stored next to each other are still named. Few, because each one has already
 * used up the S3 client's own retries, and a fault that covers every object, such as a policy that
 * denies one prefix, shows no other sign.
 */
export const MAX_UNREADABLE_IN_A_ROW = 5;

/**
 * Checks the stored objects of one verification and tells an object storage cannot return from a
 * storage that is down or refuses everything (issue #1215).
 *
 * After a read that failed for a reason other than damage, the tenant's data key is read again. It
 * was readable when the verification started, so a second failure is an outage or a lost
 * permission. That, or {@link MAX_UNREADABLE_IN_A_ROW} failures with no answer in between, ends the
 * verification with the storage error, because it says nothing about the backup (issue #439).
 * Otherwise the fault is the object's, and its check comes back as `unreadable`.
 *
 * One instance serves one verification. Checks may run at the same time.
 */
export class StoredObjectChecker {
  private _unreadable_in_a_row = 0;
  private _ended_by: { readonly error: unknown } | undefined;

  constructor(private readonly _ctx: TenantContext) {}

  /**
   * Runs one object's check. `read_and_compare` returns what it found, or throws what the read
   * threw. `label` names the object in the log. Once a check has ended the verification, every
   * later one rejects with the same error and reads nothing.
   */
  async check(
    label: string,
    read_and_compare: () => Promise<StoredObjectStatus>,
  ): Promise<StoredObjectStatus> {
    if (this._ended_by !== undefined) throw this._ended_by.error;
    try {
      const status = await read_and_compare();
      this._unreadable_in_a_row = 0;
      return status;
    } catch (err) {
      const status = await this.status_of_failed_read(err);
      if (status === 'unreadable')
        logger.warn(`Storage could not return ${label}: ${text_of(err)}`);
      return status;
    }
  }

  /** The status a failed read stands for. Throws when the failure is not this object's alone. */
  private async status_of_failed_read(err: unknown): Promise<StoredObjectStatus> {
    const failure = classify_stored_read_failure(err);
    if (failure instanceof UnreadableContentError) {
      this._unreadable_in_a_row = 0;
      return is_absent_object_error(failure.cause) ? 'absent' : 'damaged';
    }
    this._unreadable_in_a_row++;
    const object_alone =
      !is_cancellation(err) &&
      this._unreadable_in_a_row < MAX_UNREADABLE_IN_A_ROW &&
      (await this.storage_still_answers());
    if (object_alone) return 'unreadable';
    this._ended_by ??= { error: err };
    throw err;
  }

  /** Whether storage still returns the data key, which this verification read when it started. */
  private async storage_still_answers(): Promise<boolean> {
    try {
      await this._ctx.storage.get(DEK_KEY);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Runs a streamed read a second time when its body broke off. The S3 client retries a buffered
 * read, but not a stream, whose consumer already has part of the object. A check keeps nothing
 * from the first pass, so it can start over, and one dropped connection fails no healthy file.
 */
export async function restart_broken_stream<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    const failure = classify_stored_read_failure(err);
    // More than one attempt means the client already retried the request itself.
    if (failure instanceof StorageUnavailableError && failure.attempts === 1) return read();
    throw err;
  }
}

function is_cancellation(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function text_of(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
