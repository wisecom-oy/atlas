import type {
  BackupContainer,
  ContainerLoopNames,
} from '@/services/backup/full-snapshot-container-loop';
import type { EntryAccessors } from '@/services/backup/full-snapshot-entry-changes';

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

/** The containers the run backs up, and a warning for each one the listing left out that still exists. */
export interface ConfirmedContainers<G> {
  readonly containers: readonly G[];
  readonly warnings: readonly string[];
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
 * with a warning, and the run treats it like any listed container. Any other failure of the read
 * ends the run before it writes anything. Without `find`, the listing is believed, as before.
 */
export async function confirm_unlisted_containers<E, G extends BackupContainer>(
  check: UnlistedContainerCheck<E, G>,
  listed: readonly G[],
): Promise<ConfirmedContainers<G>> {
  const { find } = check;
  if (find === undefined) return { containers: listed, warnings: [] };
  const unlisted = unlisted_container_ids(check.entry_keys, check.previous_entries, listed);
  const found: G[] = [];
  for (const container_id of unlisted) {
    const container = await find(check.tenant_id, check.mailbox_id, container_id);
    if (container !== undefined) found.push(container);
  }
  return {
    containers: [...listed, ...found],
    warnings: found.map((container) => unlisted_container_warning(check.names, container)),
  };
}

/** The warning for a container Microsoft Graph left off the listing although it still exists. */
function unlisted_container_warning(names: ContainerLoopNames, container: BackupContainer): string {
  return (
    `${names.container_label} ${container.display_name} was missing from Microsoft Graph's ` +
    'listing, but a direct read found it'
  );
}
