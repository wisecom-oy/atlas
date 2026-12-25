import { QUARANTINE_PREFIX } from '@wisecom/atlas-core/services/quarantine/stored-object-quarantine';
import type { ObjectStorage } from '@wisecom/atlas-types';
import { backup_data_prefixes } from '@/adapters/request-observation/storage-key-classifier';
import { REGISTRY_KEY } from '@/adapters/s3-identity-registry-repository.adapter';
import { DEK_META_KEY } from '@/adapters/tenant-context/tenant-dek-bootstrap';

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
  REGISTRY_KEY,
];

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
  if (found_key === undefined || (await storage.exists(DEK_META_KEY))) return undefined;
  return found_key;
}
