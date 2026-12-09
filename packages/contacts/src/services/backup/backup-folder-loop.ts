import {
  sync_full_snapshot_containers,
  type ContainerLoopNames,
  type ContainerLoopState,
  type ContainerLoopSteps,
} from '@wisecom/atlas-core/services/backup/full-snapshot-container-loop';
import type {
  BackupProgressReporter,
  ContactManifestEntry,
  GraphContactFolder,
  OperationControlOptions,
} from '@wisecom/atlas-types';

import { type FolderSyncDeps, sync_folder } from '@/services/backup/backup-folder-sync';

/** How the shared container loop names contact folders. */
export const FOLDER_LOOP_NAMES: ContainerLoopNames = {
  workload: 'contacts',
  container_label: 'Contacts folder',
  item_noun: 'contact',
};

/** Final entries and delta links for every listed folder, plus run-level counts. */
export interface FolderLoopOutcome {
  readonly entries: readonly ContactManifestEntry[];
  readonly delta_link_by_folder: Record<string, string>;
  readonly objects_stored: number;
  readonly errors: string[];
  readonly interrupted: boolean;
}

/** Inputs describing the previous, consistent state of the mailbox. */
export type FolderLoopState = ContainerLoopState<ContactManifestEntry>;

/** The per-folder steps of one run: a delta sync of each folder on top of its previous contacts. */
export function folder_loop_steps(
  deps: FolderSyncDeps,
): ContainerLoopSteps<GraphContactFolder, ContactManifestEntry> {
  return {
    should_interrupt: deps.should_interrupt,
    sync: (folder, base, read_link) => sync_folder(deps, folder, base, read_link),
    id_of: (entry) => entry.contact_id,
    container_of: (entry) => entry.folder_id,
  };
}

/**
 * Syncs every listed folder in order through the shared container loop, in the folder names this
 * package's tests read. Folders that are interrupted or fail keep their previous entries and delta
 * link, so the next run retries them from a consistent point.
 */
export async function sync_all_folders(
  deps: FolderSyncDeps,
  folders: readonly GraphContactFolder[],
  state: FolderLoopState,
  control: OperationControlOptions,
  reporter: BackupProgressReporter,
): Promise<FolderLoopOutcome> {
  const outcome = await sync_full_snapshot_containers(
    FOLDER_LOOP_NAMES,
    folder_loop_steps(deps),
    folders,
    state,
    control,
    reporter,
  );
  return {
    entries: outcome.entries,
    delta_link_by_folder: outcome.delta_link_by_container,
    objects_stored: outcome.objects_stored,
    errors: outcome.errors,
    interrupted: outcome.interrupted,
  };
}
