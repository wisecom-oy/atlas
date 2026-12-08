import { NotFoundError, type UserIdentityResolver } from '@wisecom/atlas-types';
import { graph_status_of } from '@wisecom/atlas-m365-graph';
import { resolve_owner_object_id } from '@/operation-inputs/owner-resolution';

/** What a restore target names, for the error that reports it absent. */
export type RestoreTargetKind = 'owner' | 'mailbox' | 'site';

/**
 * Resolves a restore target given as an email or object ID through `identity`, which is
 * `RestoreSide.target_identity`: Graph alone, in the tenant the restore writes to. An object ID
 * passes through without a lookup; an absent target rejects with a `NotFoundError` naming it.
 */
export async function resolve_target_owner_id(
  identity: UserIdentityResolver,
  tenant_id: string,
  target: string,
  kind: RestoreTargetKind,
): Promise<string> {
  return rethrow_target_not_found(target, kind, () =>
    resolve_owner_object_id(identity, tenant_id, target),
  );
}

/**
 * Runs a target lookup, reporting an absent target (a Graph `404`, or a resolver's own
 * `NotFoundError`) as a `NotFoundError` that names it as the restore target. Any other failure,
 * such as a `403` or an outage, is passed on unchanged: it says Graph could not answer, not that
 * the target is absent.
 */
export async function rethrow_target_not_found<T>(
  target: string,
  kind: RestoreTargetKind,
  lookup: () => Promise<T>,
): Promise<T> {
  try {
    return await lookup();
  } catch (err) {
    if (!(err instanceof NotFoundError) && graph_status_of(err) !== 404) throw err;
    throw new NotFoundError(
      `Restore target ${kind} "${target}" was not found in Microsoft Graph.`,
      { cause: err },
    );
  }
}
