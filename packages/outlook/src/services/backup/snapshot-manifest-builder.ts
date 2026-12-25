import { randomUUID } from 'node:crypto';
import type { Snapshot } from '@wisecom/atlas-types';
import { SnapshotStatus } from '@wisecom/atlas-types';
import type {
  ExcludedFolder,
  MailFolder,
  MailboxPurpose,
  Manifest,
  ManifestEntry,
  ManifestObjectLockPolicy,
  RemovedObjectRun,
} from '@wisecom/atlas-types';
import type { BackupSyncMode } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { excluded_a_mail_destination } from '@/services/shared/folder-exclusion';
import type { BackupMailbox } from '@/services/backup/mailbox-sync-run';

export interface OwnerIdentityHint {
  readonly owner_email?: string | undefined;
  readonly owner_display_name?: string | undefined;
}

/** Creates a snapshot record in IN_PROGRESS state. */
export function create_pending_snapshot(
  mailbox: BackupMailbox,
  identity?: OwnerIdentityHint,
): Snapshot {
  return {
    id: randomUUID(),
    tenant_id: mailbox.tenant_id,
    owner_id: mailbox.owner_id,
    ...(identity?.owner_email !== undefined && { owner_email: identity.owner_email }),
    ...(identity?.owner_display_name !== undefined && {
      owner_display_name: identity.owner_display_name,
    }),
    started_at: new Date(),
    object_count: 0,
    status: SnapshotStatus.IN_PROGRESS,
  };
}

/** Returns a copy of the snapshot marked as COMPLETED with final counts. */
export function mark_snapshot_completed(snapshot: Snapshot, object_count: number): Snapshot {
  return {
    ...snapshot,
    completed_at: new Date(),
    object_count,
    status: SnapshotStatus.COMPLETED,
  };
}

/** Optional manifest facts that not every run has. */
export interface ManifestBuildExtras extends OwnerIdentityHint {
  readonly previous_total_objects?: number | undefined;
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  readonly mailbox_purpose?: MailboxPurpose | undefined;
  /** Folders this run did not capture, with why. */
  readonly excluded_folders?: ExcludedFolder[] | undefined;
  /** Folders this run selected for capture. */
  readonly folders?: MailFolder[] | undefined;
  /** Message IDs this run's delta removed; recorded only when non-empty. */
  readonly removed_object_ids?: string[] | undefined;
  /** Which folder reported each of those IDs. */
  readonly removed_object_runs?: RemovedObjectRun[] | undefined;
  /** Folders with entries whose new delta link is not saved. */
  readonly unfinished_folder_ids?: string[] | undefined;
}

/**
 * Assembles the manifest of `snapshot`, recording its id and owner. When the current sync found
 * no new entries, carries forward the prior backup's total_objects so the stale-delta
 * safeguard does not mistake an unchanged mailbox for a never-backed-up one.
 * mailbox_purpose (Graph userPurpose at backup time) is recorded when known.
 */
export function build_manifest(
  snapshot: Pick<Snapshot, 'id' | 'owner_id'>,
  entries: ManifestEntry[],
  delta_links: Record<string, string>,
  extras: ManifestBuildExtras = {},
): Manifest {
  const total_size_bytes = entries.reduce((sum, e) => {
    const att_size = e.attachments?.reduce((a, att) => a + att.size_bytes, 0) ?? 0;
    return sum + e.size_bytes + att_size;
  }, 0);
  return {
    id: randomUUID(),
    tenant_id: '',
    owner_id: snapshot.owner_id,
    snapshot_id: snapshot.id,
    created_at: new Date(),
    total_objects: Math.max(entries.length, extras.previous_total_objects ?? 0),
    total_size_bytes,
    delta_links,
    id_format: 'immutable',
    ...(extras.object_lock ? { object_lock: extras.object_lock } : {}),
    ...(extras.mailbox_purpose ? { mailbox_purpose: extras.mailbox_purpose } : {}),
    ...(extras.owner_email !== undefined && { owner_email: extras.owner_email }),
    ...(extras.owner_display_name !== undefined && {
      owner_display_name: extras.owner_display_name,
    }),
    ...(extras.excluded_folders && extras.excluded_folders.length > 0
      ? { excluded_folders: extras.excluded_folders }
      : {}),
    ...(extras.folders && extras.folders.length > 0 ? { folders: extras.folders } : {}),
    ...(extras.removed_object_ids && extras.removed_object_ids.length > 0
      ? {
          removed_object_ids: extras.removed_object_ids,
          ...(extras.removed_object_runs && { removed_object_runs: extras.removed_object_runs }),
        }
      : {}),
    ...(extras.unfinished_folder_ids && { unfinished_folder_ids: extras.unfinished_folder_ids }),
    entries,
  };
}

/**
 * Returns the run's removals when it captured every folder mail could have moved to, otherwise
 * `undefined`. A move shows up as a removal from one folder and an entry in another, so a run that
 * filtered, excluded, or failed to finish such a folder could record the removal without the new
 * location and hide a live message (issues #512, #534).
 */
export function select_recordable_removals(
  removed_ids: string[],
  folder_filter: readonly string[] | undefined,
  folders: {
    readonly completed: number;
    readonly selected: number;
    readonly excluded: readonly ExcludedFolder[];
  },
): string[] | undefined {
  const captured_every_folder =
    !folder_filter?.length &&
    folders.completed === folders.selected &&
    !excluded_a_mail_destination(folders.excluded);
  return captured_every_folder ? removed_ids : undefined;
}

/** Names the folder behind each stretch of a run's removals, which it gathered in folder order. */
export function removal_runs_by_folder(
  folders: readonly MailFolder[],
  removal_counts: Readonly<Record<string, number>>,
): RemovedObjectRun[] {
  return folders
    .map(({ folder_id }) => ({ count: removal_counts[folder_id] ?? 0, folder_id }))
    .filter((run) => run.count > 0);
}

/** The folders that hold entries of this run while its saved links do not include their new one. */
export function folders_without_saved_link(
  entries: readonly ManifestEntry[],
  saved_links: Readonly<Record<string, string>>,
): string[] {
  const folder_ids = new Set(entries.map((entry) => entry.folder_id));
  return [...folder_ids].filter((id): id is string => !!id && saved_links[id] === undefined);
}

/**
 * Drops the new delta link of every folder that reported removals when a folder failed or was
 * interrupted, so the folder keeps its previous link and the next run receives those removals
 * again (issue #531). A filtered or excluded run keeps its links: it can never record removals,
 * and holding the links back would stop those folders' cursors for good.
 */
export function withhold_links_of_unrecorded_removals(
  new_links: Record<string, string>,
  removal_counts: Readonly<Record<string, number>>,
  selected_folder_count: number,
): Record<string, string> {
  if (Object.keys(new_links).length === selected_folder_count) return new_links;
  return Object.fromEntries(
    Object.entries(new_links).filter(([folder_id]) => !removal_counts[folder_id]),
  );
}

/**
 * Counts the folders a run had to finish to record its removals: the folders it walked plus any
 * deleted while the tree was listed. A vanished folder is never walked, so a run that met one
 * holds back the links of folders with removals, as a failed folder does, and the next run reads
 * those removals again once the listing is stable (issue #690). A filtered run never records
 * removals, so it counts only what it walked and advances its links as any filtered run does: a
 * folder outside the selection that vanished would otherwise hold back links for nothing.
 */
export function count_folders_to_finish(
  walked: readonly MailFolder[],
  excluded: readonly ExcludedFolder[],
  folder_filter: readonly string[] | undefined,
): number {
  if (folder_filter?.length) return walked.length;
  return (
    walked.length + excluded.filter((folder) => folder.reason === 'deleted-during-listing').length
  );
}

/** Resolves whether a mailbox run is full, incremental, or its initial backup. */
export function resolve_sync_mode(
  force_full: boolean | undefined,
  saved_links: Record<string, string>,
): BackupSyncMode {
  if (force_full) return 'full';
  return Object.keys(saved_links).length > 0 ? 'incremental' : 'initial';
}

/**
 * Returns the previous manifest's delta links for an incremental sync.
 * Manifests captured before the ImmutableId switch carry mutable IDs in both
 * delta links and entries; resuming them would mix ID formats, so the first
 * backup after upgrade restarts full (issue #48).
 */
export function resolve_saved_delta_links(previous: Manifest | undefined): Record<string, string> {
  if (!previous) return {};
  if (previous.id_format !== 'immutable') {
    logger.info(
      'previous snapshot uses legacy mutable message IDs; restarting with a full sync (issue #48)',
    );
    return {};
  }
  return previous.delta_links;
}
