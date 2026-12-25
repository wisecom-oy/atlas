import { NotFoundError } from '@/errors/atlas-errors';

/**
 * The bucket holds data encrypted with the tenant's data key, but not the key object itself. The
 * key was lost, so opening the tenant refuses instead of creating a new one: a new key opens none
 * of the existing backups, and a run that succeeded with it would hide the loss (issue #1216).
 *
 * A `NotFoundError` with its code, because reading a tenant without a key has always rejected with
 * that one. Test for this class first: a plain `NotFoundError` means nothing was ever backed up.
 */
export class DataKeyMissingError extends NotFoundError {
  constructor(
    readonly tenant_id: string,
    /** The storage key of the missing data key object. */
    readonly key: string,
    /** The storage key of one object that only the missing data key opens. */
    readonly found_key: string,
    options?: { cause?: unknown },
  ) {
    super(
      `The data key of tenant ${tenant_id} is missing: ${key} does not exist, but the bucket ` +
        `holds data encrypted with it, such as ${found_key}. Nothing was written. Put the key ` +
        'object back from an older object version or from a copy of the bucket, then run again. ' +
        'A new key cannot open the existing backups.',
      options,
    );
  }
}
