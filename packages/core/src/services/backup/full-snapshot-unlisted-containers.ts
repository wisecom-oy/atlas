import type {
  BackupContainer,
  ContainerLoopNames,
} from '@/services/backup/full-snapshot-container-loop';
import type { EntryAccessors } from '@/services/backup/full-snapshot-entry-changes';
import { is_full_snapshot_run_fatal } from '@/services/shared/full-snapshot/full-snapshot-run-fatal';

/**
 * Reads one container the previous snapshot holds that the listing left out: the container when
 * it still exists, undefined when Graph confirmed it gone.
 */
export type FindUnlistedContainer<G> = (
  tenant_id: string,
  mailbox_id: string,
  container_id: string,
) => Promise<G | undefined>;

/** What a run's listing check needs: the listing, the previous entries, and how to read one container. */
export interface UnlistedContainerCheck<E, G> {
  readonly tenant_id: string;
  readonly mailbox_id: string;
  readonly names: ContainerLoopNames;
  readonly entry_keys: EntryAccessors<E>;
  readonly previous_entries: readonly E[];
  readonly find: FindUnlistedContainer<G> | undefined;
}

/**
 * The containers the run backs up, a warning for each one the listing left out that still exists,
 * and the previous entries of each left-out container whose direct read failed, which the run
 * keeps with an error line for each such container.
 */
export interface ConfirmedContainers<E, G> {
  readonly containers: readonly G[];
  readonly warnings: readonly string[];
  readonly kept_entries: readonly E[];
  /** The left-out containers whose read failed, whose previous records the snapshot keeps. */
  readonly kept_container_ids: readonly string[];
  readonly errors: readonly string[];
}

/** Containers the previous snapshot's entries live in that the listing does not name, in entry order. */
export function unlisted_container_ids<E>(
  entry_keys: EntryAccessors<E>,
  previous_entries: readonly E[],
  listed: readonly BackupContainer[],
): string[] {
  const listed_ids = new Set(listed.map((container) => container.id));
  const unlisted = new Set<string>();
  for (const entry of previous_entries) {
    const container_id = entry_keys.container_of(entry);
    if (!listed_ids.has(container_id)) unlisted.add(container_id);
  }
  return [...unlisted];
}

/**
 * Reads every container the previous snapshot holds that the listing left out, one direct read
 * each, before its items can be recorded as removed (issue #1075). A container Graph confirms
 * gone stays out, so its items are removed as before. One that still exists joins the listing,
 * with a warning, and the run treats it like any listed container. When the read fails, the
 * container's previous entries and record are kept and the run is partial: stopping the run instead would
 * repeat on every later run while the read keeps failing, and no snapshot would ever replace the
 * one that holds the container. Auth, licence and storage-full failures still end the run, as
 * they do for a listed container. Without `find`, the listing is believed, as before.
 */
export async function confirm_unlisted_containers<E, G extends BackupContainer>(
  check: UnlistedContainerCheck<E, G>,
  listed: readonly G[],
): Promise<ConfirmedContainers<E, G>> {
  const { find } = check;
  if (find === undefined) {
    return {
      containers: listed,
      warnings: [],
      kept_entries: [],
      kept_container_ids: [],
      errors: [],
    };
  }
  const unlisted = unlisted_container_ids(check.entry_keys, check.previous_entries, listed);
  const found: G[] = [];
  const unconfirmed: string[] = [];
  const errors: string[] = [];
  for (const container_id of unlisted) {
    try {
      const container = await find(check.tenant_id, check.mailbox_id, container_id);
      if (container !== undefined) found.push(container);
    } catch (err) {
      if (is_full_snapshot_run_fatal(err)) throw err;
      unconfirmed.push(container_id);
      errors.push(unconfirmed_container_error(check.names, container_id, err));
    }
  }
  return {
    containers: [...listed, ...found],
    warnings: found.map((container) => unlisted_container_warning(check.names, container)),
    kept_entries: entries_in_containers(check.entry_keys, check.previous_entries, unconfirmed),
    kept_container_ids: unconfirmed,
    errors,
  };
}

/**
 * Adds the kept entries of unconfirmed containers to the entries the run synced. An item that
 * moved into a container synced this run is already there, and the synced view wins.
 */
export function merge_kept_entries<E>(
  entry_keys: EntryAccessors<E>,
  synced: readonly E[],
  kept: readonly E[],
): E[] {
  const synced_ids = new Set(synced.map(entry_keys.id_of));
  return [...synced, ...kept.filter((entry) => !synced_ids.has(entry_keys.id_of(entry)))];
}

function entries_in_containers<E>(
  entry_keys: EntryAccessors<E>,
  entries: readonly E[],
  container_ids: readonly string[],
): E[] {
  const ids = new Set(container_ids);
  return entries.filter((entry) => ids.has(entry_keys.container_of(entry)));
}

/** The error line for a left-out container whose direct read failed. */
function unconfirmed_container_error(
  names: ContainerLoopNames,
  container_id: string,
  err: unknown,
): string {
  const message = err instanceof Error ? err.message : String(err);
  return (
    `${names.container_label} ${container_id} was missing from Microsoft Graph's listing and a ` +
    `direct read failed, so its previous ${names.item_noun}s were kept: ${message}`
  );
}

/** The warning for a container Microsoft Graph left off the listing although it still exists. */
function unlisted_container_warning(names: ContainerLoopNames, container: BackupContainer): string {
  return (
    `${names.container_label} ${container.display_name} was missing from Microsoft Graph's ` +
    'listing, but a direct read found it'
  );
}
