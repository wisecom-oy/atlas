import type {
  ContactFolderRecord,
  ContactManifestEntry,
  ContactsConnector,
  MailboxRef,
} from '@wisecom/atlas-types';

import { error_message } from '@/services/shared/error-message';
import { is_full_snapshot_run_fatal } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-run-fatal';
import { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';

/** Source-to-target folder mapping produced before any contact is written. */
export interface FolderMapping {
  /** Target folder id keyed by source folder id. */
  readonly target_by_source: ReadonlyMap<string, string>;
  readonly folders_created: number;
  readonly errors: string[];
}

/**
 * Keys folders by their display-name chain, which is how source and target trees line up.
 * Exchange compares folder names without case and rejects a sibling that differs only in case,
 * so the key does too: a target folder named `sub` receives a source folder named `Sub`.
 */
function path_key(path: readonly string[]): string {
  return JSON.stringify(path.map((name) => name.toLowerCase()));
}

/** Whether `path` lies on the way down to `descendant`, or is `descendant` itself. */
function is_on_path_to(path: readonly string[], descendant: readonly string[]): boolean {
  return path_key(descendant.slice(0, path.length)) === path_key(path);
}

/**
 * The snapshot folders that hold at least one of `entries`, with the snapshot folders above them,
 * in snapshot order. A parent comes along because a missing folder is created inside it, so a
 * selected contact in `Team/Sub` needs `Team` mapped first.
 */
export function folders_holding(
  folders: readonly ContactFolderRecord[],
  entries: readonly ContactManifestEntry[],
): ContactFolderRecord[] {
  const held = new Set(entries.map((entry) => entry.folder_id));
  const held_paths = folders
    .filter((folder) => held.has(folder.folder_id))
    .map((folder) => folder.path);
  return folders.filter((folder) => held_paths.some((path) => is_on_path_to(folder.path, path)));
}

/**
 * Maps each source folder onto the target mailbox, creating missing folders parent-first.
 * The default folder (empty path) maps to the target's default Contacts folder.
 */
export async function map_source_folders(
  connector: ContactsConnector,
  target: MailboxRef,
  source_folders: readonly ContactFolderRecord[],
): Promise<FolderMapping> {
  const existing = await connector.list_contact_folders(target);
  const path_ids = new Map<string, string>(
    existing.map((folder) => [path_key(folder.path), folder.id]),
  );
  const target_by_source = new Map<string, string>();
  const errors: string[] = [];
  const refusals = new RestoreWriteRefusals();
  let folders_created = 0;

  const ordered = [...source_folders].sort((a, b) => a.path.length - b.path.length);
  for (const folder of ordered) {
    const found = path_ids.get(path_key(folder.path));
    if (found !== undefined) {
      target_by_source.set(folder.folder_id, found);
      continue;
    }
    const parent_id = path_ids.get(path_key(folder.path.slice(0, -1)));
    if (parent_id === undefined) {
      errors.push(`Contacts folder ${folder.display_name} has no restored parent folder`);
      continue;
    }
    try {
      const created = await connector.create_contact_folder(target, parent_id, folder.display_name);
      path_ids.set(path_key(folder.path), created.id);
      target_by_source.set(folder.folder_id, created.id);
      folders_created += 1;
      refusals.record_accepted_write();
    } catch (err) {
      const failure = refusals.attribute_container(err);
      if (is_full_snapshot_run_fatal(failure)) throw failure;
      errors.push(
        `Contacts folder ${folder.display_name} could not be created: ${error_message(failure)}`,
      );
    }
  }

  return { target_by_source, folders_created, errors };
}
