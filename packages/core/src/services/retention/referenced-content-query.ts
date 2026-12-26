import type {
  ReferencedContentQuery,
  ReferencedContentResult,
  TenantContext,
  TenantContextFactory,
  UnknownContentReferences,
  UnknownReferencesReason,
} from '@wisecom/atlas-types';
import { UnsupportedFormatVersionError } from '@wisecom/atlas-types';
import { is_prune_interrupted } from '@/services/retention/prune-interruption';
import { ReferenceReadStorage } from '@/services/retention/reference-read-storage';
import type { ReferencedKeySet } from '@/services/retention/referenced-key-set';
import { read_owner_references, stored_manifests } from '@/services/retention/remaining-references';
import type {
  PrunableManifest,
  SnapshotPruneTarget,
} from '@/services/retention/snapshot-prune-target';
import { logger } from '@/utils/logger';

/** Matches no object, so every satellite counts: no run has removed any of them. */
const NOTHING_EXCLUDED: ReadonlySet<string> = new Set();

/**
 * Sorts the candidates into referenced and unreferenced, from the same references the content sweep
 * of this prune target would keep content for (issue #1150).
 *
 * Holds no lease and writes nothing, so it runs on a copy of a bucket with a read-only credential.
 * Whatever keeps the references from being known, a change under the read included, gives an
 * `unknown` result that says nothing about any candidate. Any other failure, such as a storage
 * outage or a refused read, rejects.
 *
 * @throws TypeError when a candidate is not under the target's content prefixes.
 */
export async function find_referenced_content<M extends PrunableManifest>(
  tenant_factory: Pick<TenantContextFactory, 'create_readonly'>,
  tenant_id: string,
  query: ReferencedContentQuery,
  target_of: (ctx: TenantContext) => SnapshotPruneTarget<M>,
): Promise<ReferencedContentResult> {
  if (is_prune_interrupted(query)) return unknown_because('interrupted');
  const ctx = await tenant_factory.create_readonly(tenant_id);
  try {
    const storage = new ReferenceReadStorage(ctx.storage, () => is_prune_interrupted(query));
    const target = target_of({ ...ctx, storage });
    assert_content_keys(target, query.candidates);
    const references = await read_unless_changed(target, storage);
    return is_prune_interrupted(query) ? unknown_because('interrupted') : sorted(query, references);
  } catch (err) {
    // The storage ends a cancelled read by raising, and readers wrap what it raises.
    if (is_prune_interrupted(query)) return unknown_because('interrupted');
    throw err;
  } finally {
    ctx.destroy();
  }
}

/**
 * Reads the references, then checks that nothing they came from changed meanwhile. A prune or a
 * copy job that folds one manifest into another and removes it would otherwise let both be read
 * without the content they share. A change also explains an object that went missing, so it is
 * reported ahead of damage.
 */
async function read_unless_changed<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  storage: ReferenceReadStorage,
): Promise<ReferencedKeySet | UnknownContentReferences> {
  const references = await read_current_references(target);
  return (await storage.has_changed()) ? unknown_because('changed_during_read') : references;
}

async function read_current_references<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
): Promise<ReferencedKeySet | UnknownContentReferences> {
  let manifest_count = 0;
  async function* counted_manifests(): AsyncGenerator<M> {
    for await (const manifest of stored_manifests(target)) {
      manifest_count++;
      yield manifest;
    }
  }
  try {
    const owner = await read_owner_references(target, {
      remaining: counted_manifests(),
      excluded_keys: NOTHING_EXCLUDED,
    });
    if (owner.status === 'complete') {
      return manifest_count === 0 ? unknown_because('no_snapshots') : owner.references;
    }
    return owner.status === 'unreadable_objects'
      ? unknown_because(owner.status, owner.unreadable_keys)
      : unknown_because(owner.status);
  } catch (err) {
    // The sweep fails its whole prune here. This call has an answer for it: not known.
    if (!(err instanceof UnsupportedFormatVersionError)) throw err;
    logger.warn(`The content references of this ${target.label} owner are unknown: ${err.message}`);
    return unknown_because('unreadable_objects');
  }
}

/**
 * Refuses a key the owner's references say nothing about: another owner's, another workload's, or
 * no content at all. Reported as unreferenced, it would read as safe to delete.
 */
function assert_content_keys<M extends PrunableManifest>(
  target: SnapshotPruneTarget<M>,
  candidates: readonly string[],
): void {
  const foreign = candidates.filter(
    (key) => !target.content_prefixes.some((prefix) => is_object_under(key, prefix)),
  );
  if (foreign.length === 0) return;
  const others = foreign.length > 1 ? ` and ${foreign.length - 1} more` : '';
  throw new TypeError(
    `Every candidate must be a content key of this ${target.label} owner, under ` +
      `${target.content_prefixes.join(' or ')}; got ${JSON.stringify(foreign[0])}${others}`,
  );
}

function is_object_under(key: unknown, prefix: string): boolean {
  return typeof key === 'string' && key.startsWith(prefix) && key.length > prefix.length;
}

function sorted(
  { candidates }: ReferencedContentQuery,
  references: ReferencedKeySet | UnknownContentReferences,
): ReferencedContentResult {
  if ('status' in references) return references;
  const referenced: string[] = [];
  const unreferenced: string[] = [];
  for (const key of candidates) (references.has(key) ? referenced : unreferenced).push(key);
  return { status: 'complete', referenced, unreferenced };
}

function unknown_because(
  reason: UnknownReferencesReason,
  unreadable_keys: readonly string[] = [],
): UnknownContentReferences {
  return {
    status: 'unknown',
    reason,
    ...(unreadable_keys.length > 0 && { unreadable_keys: [...unreadable_keys] }),
  };
}
