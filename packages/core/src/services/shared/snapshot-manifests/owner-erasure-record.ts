import type {
  HeldOwnerLease,
  LatestReadableManifest,
  ObjectStorage,
  OwnerLeaseWorkload,
  StorageObjectVersion,
} from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';
import { logger } from '@/utils/logger';

/**
 * The record an owner erasure leaves while any of the owner's manifests may outlive it.
 *
 * Object Lock can keep a manifest whose older manifests and content are gone, and an erasure can
 * die partway. Nothing in the surviving manifests says so, and a backup that resumed from one would
 * skip every item only the erased manifests recorded (issue #1154). The erasure therefore first
 * writes down the snapshots that existed when it began, and a backup never builds on one of them.
 *
 * The record names snapshots rather than being a flag, so it stays right after the next full
 * backup: deleting that backup's snapshot makes a retained manifest the newest again.
 */

/** The body format this build writes and reads. */
const ERASURE_RECORD_FORMAT_VERSION = 1;

/** The owner an erasure record belongs to, exactly as the workload's keys name it. */
export interface ErasedOwner {
  readonly workload: Exclude<OwnerLeaseWorkload, 'tenant'>;
  /** The normalized mailbox, drive owner, site or team id. */
  readonly owner_id: string;
}

/** The snapshots an erasure of the owner covered. */
export interface OwnerErasure {
  /**
   * Whether a snapshot, or a cursor bound to it, dates from before the erasure. A cursor that names
   * no snapshot (`undefined`) does once the owner has a record, since every current one is bound.
   */
  readonly covers: (snapshot_id: string | null | undefined) => boolean;
}

/** An owner with no erasure on record: every snapshot may be built on. */
export const NO_ERASURE: OwnerErasure = Object.freeze({ covers: () => false });

/** A record that cannot be read. Every snapshot counts as covered, which costs only a full read. */
const UNREADABLE_ERASURE: OwnerErasure = Object.freeze({ covers: () => true });

/** The key of an owner's erasure record, beside the owner's delta cursor. */
export function owner_erasure_key({ workload, owner_id }: ErasedOwner): string {
  return workload === 'outlook'
    ? `_meta/outlook-erasures/${owner_id}.json`
    : `${workload}/_meta/${owner_id}/erasure.json`;
}

function manifest_prefix_of({ workload, owner_id }: ErasedOwner): string {
  return `${workload === 'outlook' ? '' : `${workload}/`}manifests/${owner_id}/`;
}

/** The snapshot a manifest key names; undefined for any other key under the prefix. */
function snapshot_id_of(manifest_prefix: string, key: string): string | undefined {
  if (!key.startsWith(manifest_prefix) || !key.endsWith('.json')) return undefined;
  const snapshot_id = key.slice(manifest_prefix.length, -'.json'.length);
  return snapshot_id === '' || snapshot_id.includes('/') ? undefined : snapshot_id;
}

/**
 * Records the owner's snapshots before an erasure removes the first object. Noncurrent versions
 * count too: the sweep removes delete markers and can uncover them. An owner without a manifest
 * gets no record. The body is plaintext, because an erasure runs without the tenant key; the
 * snapshot ids in it already stand in the manifest keys.
 */
export async function record_owner_erasure(
  storage: Pick<ObjectStorage, 'list' | 'put'> & {
    list_versions(prefix: string): Promise<readonly StorageObjectVersion[]>;
  },
  owner: ErasedOwner,
): Promise<void> {
  const prefix = manifest_prefix_of(owner);
  const [keys, versions] = await Promise.all([storage.list(prefix), storage.list_versions(prefix)]);
  const snapshot_ids = new Set<string>();
  for (const key of [...keys, ...versions.map((version) => version.key)]) {
    const snapshot_id = snapshot_id_of(prefix, key);
    if (snapshot_id !== undefined) snapshot_ids.add(snapshot_id);
  }
  if (snapshot_ids.size === 0) return;
  const body = { format_version: ERASURE_RECORD_FORMAT_VERSION, snapshot_ids: [...snapshot_ids] };
  await storage.put(owner_erasure_key(owner), Buffer.from(JSON.stringify(body), 'utf-8'));
}

/** Reads the owner's erasure record; {@link NO_ERASURE} when there is none. */
export async function load_owner_erasure(
  storage: Pick<ObjectStorage, 'exists' | 'get'>,
  owner: ErasedOwner,
): Promise<OwnerErasure> {
  const snapshot_ids = await read_erased_snapshot_ids(storage, owner);
  if (snapshot_ids === undefined) return NO_ERASURE;
  return snapshot_ids === 'unreadable' ? UNREADABLE_ERASURE : erasure_of(snapshot_ids);
}

/**
 * Reads the owner's erasure record for a backup that holds the owner's lease, and removes a record
 * whose snapshots are all gone. This run still honours it, for a cursor that outlived them.
 */
export async function open_owner_erasure(
  storage: Pick<ObjectStorage, 'exists' | 'get' | 'list' | 'delete'>,
  owner: ErasedOwner,
  lease: Pick<HeldOwnerLease, 'assert_held'>,
): Promise<OwnerErasure> {
  const snapshot_ids = await read_erased_snapshot_ids(storage, owner);
  if (snapshot_ids === undefined) return NO_ERASURE;
  if (snapshot_ids === 'unreadable') return UNREADABLE_ERASURE;
  const prefix = manifest_prefix_of(owner);
  const remaining = await storage.list(prefix);
  if (!remaining.some((key) => snapshot_ids.has(snapshot_id_of(prefix, key) ?? ''))) {
    lease.assert_held();
    await remove_settled_record(storage, owner_erasure_key(owner));
  }
  return erasure_of(snapshot_ids);
}

/** Where a run or a status peek starts from, without what an erasure of the owner covered. */
export interface StateSinceErasure<M, C> {
  readonly latest: LatestReadableManifest<M>;
  readonly cursor: C | undefined;
  /** The newest manifest predates the erasure, so the owner is read as if never backed up. */
  readonly starts_over: boolean;
}

/**
 * Drops the newest manifest when an erasure covered it, and the cursor with it. A cursor bound to a
 * covered snapshot is dropped on its own when a newer manifest exists.
 */
export function state_since_erasure<
  M extends { readonly snapshot_id: string },
  C extends { readonly snapshot_id?: string | null | undefined },
>(
  erasure: OwnerErasure,
  latest: LatestReadableManifest<M>,
  cursor: C | undefined,
): StateSinceErasure<M, C> {
  if (latest.manifest !== undefined && erasure.covers(latest.manifest.snapshot_id)) {
    return {
      latest: { manifest: undefined, unreadable_keys: latest.unreadable_keys },
      cursor: undefined,
      starts_over: true,
    };
  }
  const stale = cursor !== undefined && erasure.covers(cursor.snapshot_id);
  return { latest, cursor: stale ? undefined : cursor, starts_over: false };
}

function erasure_of(snapshot_ids: ReadonlySet<string>): OwnerErasure {
  return {
    covers: (snapshot_id) =>
      snapshot_id === undefined || (snapshot_id !== null && snapshot_ids.has(snapshot_id)),
  };
}

/** The snapshot ids on record, `undefined` without a record, `unreadable` for a damaged one. */
async function read_erased_snapshot_ids(
  storage: Pick<ObjectStorage, 'exists' | 'get'>,
  owner: ErasedOwner,
): Promise<ReadonlySet<string> | 'unreadable' | undefined> {
  const key = owner_erasure_key(owner);
  if (!(await storage.exists(key))) return undefined;
  let payload: Buffer;
  try {
    payload = await storage.get(key);
  } catch (err) {
    // Removed since the check: a status peek takes no lease.
    if (is_absent_object_error(err)) return undefined;
    throw err;
  }
  const snapshot_ids = parse_snapshot_ids(payload);
  if (snapshot_ids !== undefined) return snapshot_ids;
  logger.warn(`The erasure record at ${key} is not readable; the owner is read in full`);
  return 'unreadable';
}

function parse_snapshot_ids(payload: Buffer): ReadonlySet<string> | undefined {
  let body: { format_version?: unknown; snapshot_ids?: unknown } | null;
  try {
    body = JSON.parse(payload.toString('utf-8')) as typeof body;
  } catch {
    return undefined;
  }
  const ids = body?.snapshot_ids;
  if (body?.format_version !== ERASURE_RECORD_FORMAT_VERSION || !Array.isArray(ids)) {
    return undefined;
  }
  return ids.every((id): id is string => typeof id === 'string') ? new Set(ids) : undefined;
}

/** Removes a record that no longer guards anything. One that stays costs a read per run. */
async function remove_settled_record(
  storage: Pick<ObjectStorage, 'delete'>,
  key: string,
): Promise<void> {
  try {
    await storage.delete(key);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn(`Could not remove the erasure record at ${key}: ${reason}`);
  }
}
