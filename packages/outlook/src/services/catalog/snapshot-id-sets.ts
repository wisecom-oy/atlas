import {
  UnreadableObjectsError,
  type Manifest,
  type OutlookSnapshotIdSets,
  type TenantContext,
} from '@wisecom/atlas-types';
import { is_hashed_ids, join_hashed_ids } from '@/services/catalog/hashed-object-ids';
import {
  parse_id_placement,
  placement_of_manifest,
  type PlacementFacts,
} from '@/services/catalog/snapshot-id-placement';
import { UNLOCKED_STATE_WRITE } from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import {
  is_json_record,
  read_encrypted_json,
} from '@wisecom/atlas-core/services/shared/stored-objects/stored-json-reader';
import { write_encrypted_json } from '@wisecom/atlas-core/services/shared/stored-objects/stored-json-writer';

const ID_SET_FORMAT_VERSION = 1;
const ID_SET_LABEL = 'Outlook snapshot ID set';

/**
 * ID sets already read or written through one tenant context. They are immutable once written, so
 * a backup that counts its chain and then writes the summary reads each one once.
 */
const id_sets_by_context = new WeakMap<TenantContext, Map<string, OutlookSnapshotIdSets>>();

/** Key of one snapshot's ID-set object, beside its mailbox's summary index (#921). */
export function outlook_id_set_key(owner_id: string, snapshot_id: string): string {
  return `_meta/outlook-manifests/owners/${owner_id}/id-sets/${snapshot_id}.json`;
}

/** The hashed IDs a manifest adds and removes, with their folders. */
export function id_sets_of_manifest(
  manifest: Manifest,
  facts?: PlacementFacts,
): OutlookSnapshotIdSets {
  const placement = placement_of_manifest(manifest, facts);
  return {
    object_ids: join_hashed_ids(manifest.entries.map((entry) => entry.object_id)),
    removed_ids: join_hashed_ids(manifest.removed_object_ids ?? []),
    ...(placement && { placement }),
  };
}

/**
 * Reads one snapshot's ID sets. Undefined when the object is absent, or does not decrypt, parse or
 * name this snapshot, so the caller falls back to the manifest. A failed fetch raises.
 */
export async function read_outlook_id_sets(
  ctx: TenantContext,
  owner_id: string,
  snapshot_id: string,
): Promise<OutlookSnapshotIdSets | undefined> {
  const key = outlook_id_set_key(owner_id, snapshot_id);
  const cached = cache_of(ctx).get(key);
  if (cached !== undefined) return cached;
  let parsed: unknown;
  try {
    parsed = await read_encrypted_json(ctx, key, ID_SET_LABEL);
  } catch (err) {
    if (err instanceof UnreadableObjectsError) return undefined;
    throw err;
  }
  const sets = parse_id_set_document(parsed, owner_id, snapshot_id);
  if (sets !== undefined) cache_of(ctx).set(key, sets);
  return sets;
}

/** Stores one snapshot's ID sets, replacing any earlier object (a prune's baseline rewrites them). */
export async function write_outlook_id_sets(
  ctx: TenantContext,
  owner_id: string,
  snapshot_id: string,
  sets: OutlookSnapshotIdSets,
): Promise<void> {
  const key = outlook_id_set_key(owner_id, snapshot_id);
  await write_encrypted_json(
    ctx,
    {
      key,
      label: ID_SET_LABEL,
      reader_check: (parsed) => require_id_set_document(parsed, owner_id, snapshot_id),
      write: 'overwrite',
      confirm_read_back: false,
      object_lock_policy: UNLOCKED_STATE_WRITE,
    },
    {
      format_version: ID_SET_FORMAT_VERSION,
      owner_id,
      snapshot_id,
      object_ids: sets.object_ids,
      removed_ids: sets.removed_ids,
      placement: sets.placement,
    },
  );
  cache_of(ctx).set(key, sets);
}

/** Deletes the ID-set objects of removed snapshots; an absent one is not an error. */
export async function delete_outlook_id_sets(
  ctx: TenantContext,
  owner_id: string,
  snapshot_ids: readonly string[],
): Promise<void> {
  for (const snapshot_id of snapshot_ids) {
    const key = outlook_id_set_key(owner_id, snapshot_id);
    cache_of(ctx).delete(key);
    await ctx.storage.delete(key);
  }
}

function cache_of(ctx: TenantContext): Map<string, OutlookSnapshotIdSets> {
  let cache = id_sets_by_context.get(ctx);
  if (cache === undefined) {
    cache = new Map();
    id_sets_by_context.set(ctx, cache);
  }
  return cache;
}

function require_id_set_document(
  parsed: unknown,
  owner_id: string,
  snapshot_id: string,
): OutlookSnapshotIdSets {
  const sets = parse_id_set_document(parsed, owner_id, snapshot_id);
  if (sets === undefined) throw new Error(`The ${ID_SET_LABEL} would not read back`);
  return sets;
}

function parse_id_set_document(
  parsed: unknown,
  owner_id: string,
  snapshot_id: string,
): OutlookSnapshotIdSets | undefined {
  if (!is_json_record(parsed)) return undefined;
  if (parsed.format_version !== ID_SET_FORMAT_VERSION) return undefined;
  if (parsed.owner_id !== owner_id || parsed.snapshot_id !== snapshot_id) return undefined;
  if (!is_hashed_ids(parsed.object_ids) || !is_hashed_ids(parsed.removed_ids)) return undefined;
  const sets = { object_ids: parsed.object_ids, removed_ids: parsed.removed_ids };
  const placement = parse_id_placement(parsed.placement, sets);
  return { ...sets, ...(placement && { placement }) };
}
