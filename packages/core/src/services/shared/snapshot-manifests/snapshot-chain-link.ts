import type { SnapshotChainLink } from '@wisecom/atlas-types';

/** The scope of a run that captures the whole mailbox, drive or site. */
export const WHOLE_OWNER_SCOPE = '*';

const FOLDER_SCOPE_PREFIX = 'folder:';

/** The scope of a run limited to the folder `selector` names. */
export function folder_capture_scope(selector: string): string {
  return `${FOLDER_SCOPE_PREFIX}${selector}`;
}

/**
 * Whether a run over `run_scopes` reads everything a chain may hold, so that its manifest can stand
 * in for one of the chain's that is lost. A chain with unknown scopes may hold anything, so only a
 * run over the whole owner covers it.
 */
export function run_covers_chain(
  run_scopes: readonly string[],
  chain_scopes: readonly string[] | undefined,
): boolean {
  const whole_owner = run_scopes.includes(WHOLE_OWNER_SCOPE);
  if (chain_scopes === undefined) return whole_owner;
  return chain_scopes.every(
    (scope) => run_scopes.includes(scope) || (whole_owner && scope.startsWith(FOLDER_SCOPE_PREFIX)),
  );
}

/** The link of a manifest that holds everything the backup holds, and so needs no older one. */
export function start_of_chain(run_scopes: readonly string[]): SnapshotChainLink {
  return { builds_on: null, captured_scopes: [...run_scopes] };
}

/** The link of a manifest that needs `parent_id`, whose own chain captured `parent_scopes`. */
export function link_onto(
  parent_id: string,
  parent_scopes: readonly string[] | undefined,
  run_scopes: readonly string[],
): SnapshotChainLink {
  return {
    builds_on: parent_id,
    ...(parent_scopes && { captured_scopes: [...new Set([...parent_scopes, ...run_scopes])] }),
  };
}

/** Why a run does not build on what is stored: `reason` completes "Not resuming ...: ". */
export function describe_missing_links(missing: readonly string[]): string {
  return `${missing.length} snapshot(s) that newer ones build on are missing (${missing.join(', ')})`;
}

/** The warning of a run that read in full and still could not start a new chain. */
export function unhealed_chain_warning(missing: readonly string[], reason: string): string {
  return (
    `The new snapshot still builds on ${missing.length} missing snapshot(s) ` +
    `(${missing.join(', ')}), because ${reason}. Restores of it are refused, and the next backup ` +
    'reads in full again'
  );
}
