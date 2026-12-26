import type { ObjectStorage, StorageObjectVersion } from '@wisecom/atlas-types';
import { StorageError } from '@wisecom/atlas-types';
import { DEK_KEY } from '@/services/keys/wrapped-key-path';
import { QUARANTINE_PREFIX } from '@/services/quarantine/stored-object-quarantine';
import { is_storage_access_denied } from '@/services/shared/error-classification/storage-access-denied';
import { is_unsupported_storage_operation } from '@/services/shared/error-classification/unsupported-storage-operation';
import {
  IDENTITY_REGISTRY_KEY,
  backup_data_prefixes,
} from '@/services/shared/stored-objects/storage-key-classifier';

/**
 * Where an object proves that the tenant had a data key, and becomes unreadable for good under a new
 * one: backup data of every workload, manifests moved aside, and the identity registry, the only
 * record of departed users. Content counts without a manifest, as an unfinished bucket copy leaves
 * it. Everything else, such as leases, erasure records, probes and cursors, proves no loss, so it
 * never blocks a first backup.
 */
const LOST_KEY_EVIDENCE_PREFIXES: readonly string[] = [
  ...backup_data_prefixes(),
  QUARANTINE_PREFIX,
  IDENTITY_REGISTRY_KEY,
];

/** What proves that a tenant without a current data key had one. */
export interface LostKey {
  /**
   * One stored object that only the lost key opens, or undefined when the only proof is an older
   * version of the key object itself.
   */
  readonly found_key: string | undefined;
}

/**
 * Returns one stored key only the tenant's missing data key opens, or undefined when a data key may
 * be created. Call it only once the key was found absent: it lists one key per prefix, and a listing
 * that fails rejects, so an unanswered question is never taken for an empty bucket.
 *
 * A run that creates the key stores it before anything it encrypts. So when data turns up, another
 * run's first backup is told from a lost key by looking for the key again.
 */
export async function find_data_without_key(
  storage: Pick<ObjectStorage, 'list' | 'exists'>,
): Promise<string | undefined> {
  const found = await Promise.all(
    LOST_KEY_EVIDENCE_PREFIXES.map((prefix) => storage.list(prefix, 1)),
  );
  const [found_key] = found.flat();
  if (found_key === undefined || (await storage.exists(DEK_KEY))) return undefined;
  return found_key;
}

/**
 * Tells a lost data key from one that never existed, for a key command that found none. Undefined
 * means nothing was lost. A recovered key still needs the passphrase it was wrapped under, so an
 * older version of the key counts here even without data beside it, unlike for a first backup
 * (issue #1237). A listing that fails rejects.
 */
export async function find_lost_key(storage: ObjectStorage): Promise<LostKey | undefined> {
  const found_key = await find_data_without_key(storage);
  if (found_key !== undefined) return { found_key };
  const older = await list_recoverable_versions(storage);
  // No older version: there never was a key. A key that is there after all: another run stored it.
  if (older.length === 0 || (await storage.exists(DEK_KEY))) return undefined;
  return { found_key: undefined };
}

/** Says what is missing, what to keep, and where the recovery steps are. */
export function describe_lost_key({ found_key }: LostKey): string {
  const proof =
    found_key === undefined
      ? 'the bucket still holds an older version of it'
      : `the bucket holds data encrypted with it, such as ${found_key}`;
  return (
    `The data key is missing: ${DEK_KEY} does not exist, but ${proof}. Keep the old passphrase: ` +
    'a recovered key opens only with the passphrase it was wrapped under. Put the key object ' +
    'back, then run the same command again. The steps are in docs/troubleshooting.md, "Missing ' +
    'data key".'
  );
}

/** Every version of exactly `_meta/dek.enc` that holds a wrapper, delete markers left out. */
export async function list_wrapper_versions(
  storage: ObjectStorage,
): Promise<StorageObjectVersion[]> {
  const listed = await storage.list_versions(DEK_KEY);
  return listed.filter((v) => v.key === DEK_KEY && !v.is_delete_marker);
}

/**
 * The wrapper versions a lost key could be put back from. Storage that cannot list versions offers
 * none. A refused listing is an unanswered question, so it rejects and names the permission.
 */
async function list_recoverable_versions(storage: ObjectStorage): Promise<StorageObjectVersion[]> {
  try {
    return await list_wrapper_versions(storage);
  } catch (err) {
    if (is_unsupported_storage_operation(err)) return [];
    if (!is_storage_access_denied(err)) throw err;
    throw new StorageError(
      `${DEK_KEY} does not exist, and storage refused to list the versions of ${DEK_KEY}, so ` +
        'Atlas cannot tell a lost data key from one that never existed. Grant ' +
        's3:ListBucketVersions on the bucket and run again.',
      { cause: err },
    );
  }
}
