import type { ObjectStorage } from '@wisecom/atlas-types';
import { quarantined_copies_of } from '@wisecom/atlas-core/services/quarantine/stored-object-quarantine';
import { logger } from '@wisecom/atlas-core/utils/logger';

const SNAPSHOT_POINTER_PREFIX = '_meta/outlook-manifests/snapshots/';
const MANIFEST_ROOT = 'manifests/';
/** The most leftover pointer keys one warning names. */
const REPORTED_POINTERS = 10;

/** Key of the pointer that names a snapshot's manifest. */
export function snapshot_pointer_key(snapshot_id: string): string {
  return `${SNAPSHOT_POINTER_PREFIX}${snapshot_id}.json`;
}

/**
 * The ids of every snapshot the mailbox still has a trace of: its manifests, their quarantined
 * copies, and its hashed ID sets, which name the snapshots of a deletion that had already removed
 * the manifests (issue #1155). Noncurrent versions count, since erasure removes those too.
 *
 * Read from keys alone. A pointer's own key does not name its mailbox and its body is encrypted,
 * while an erasure has to work without the tenant key.
 */
export async function list_mailbox_snapshot_ids(
  storage: ObjectStorage,
  owner_id: string,
): Promise<Set<string>> {
  const manifest_prefix = `${MANIFEST_ROOT}${owner_id}/`;
  const prefixes = [
    manifest_prefix,
    ...quarantined_copies_of([manifest_prefix]),
    `_meta/outlook-manifests/owners/${owner_id}/id-sets/`,
  ];
  const listings = await Promise.all(
    prefixes.map(async (prefix) => {
      const [keys, versions] = await Promise.all([
        storage.list(prefix),
        storage.list_versions(prefix),
      ]);
      return [...keys, ...versions.map((version) => version.key)]
        .filter((key) => key.startsWith(prefix))
        .map(snapshot_id_of);
    }),
  );
  return new Set(listings.flat().filter((snapshot_id) => snapshot_id !== undefined));
}

/**
 * Warns about snapshot pointers in the tenant that name no stored manifest. An interrupted
 * deletion by an earlier release can leave them with nothing that ties them to a mailbox, so they
 * are reported and never deleted. A failed listing only logs: the erasure itself is done.
 */
export async function warn_of_unattributed_pointers(storage: ObjectStorage): Promise<void> {
  try {
    // Pointers first: a backup stores a manifest before its pointer, so a snapshot written between
    // the two listings is never mistaken for a leftover.
    const pointers = await storage.list(SNAPSHOT_POINTER_PREFIX);
    if (pointers.length === 0) return;
    const manifests = await Promise.all(
      [MANIFEST_ROOT, ...quarantined_copies_of([MANIFEST_ROOT])].map((root) => storage.list(root)),
    );
    const stored = new Set(manifests.flat().map(snapshot_id_of));
    const leftover = pointers.filter((key) => !stored.has(snapshot_id_of(key)));
    if (leftover.length === 0) return;
    const named = leftover.slice(0, REPORTED_POINTERS).join(', ');
    const more = leftover.length > REPORTED_POINTERS ? ', and more' : '';
    logger.warn(
      `${leftover.length} Outlook snapshot pointer(s) in this tenant name no stored manifest, so ` +
        `Atlas cannot tell which mailbox they belonged to and left them in place: ${named}${more}`,
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn(`Could not check for leftover Outlook snapshot pointers: ${reason}`);
  }
}

/** The snapshot id a key ends in. A repeated quarantine adds a timestamp after `.json`. */
function snapshot_id_of(key: string): string | undefined {
  return /([^/]+)\.json(?:\.\d+)?$/.exec(key)?.[1];
}
