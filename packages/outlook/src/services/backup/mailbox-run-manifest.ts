import { build_manifest_object_lock_policy } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import type { Manifest, SyncOptions } from '@wisecom/atlas-types';
import type { MailboxSyncPlan } from '@/services/backup/mailbox-sync-plan';
import {
  find_unreported_deletions,
  type FolderRemovals,
} from '@/services/backup/full-read-comparison';
import type { MailboxSyncTally } from '@/services/backup/mailbox-folder-sync-loop';
import type { RunChain } from '@/services/backup/run-object-count';
import {
  build_manifest,
  captured_every_mail_folder,
  count_folders_to_finish,
  folders_without_saved_link,
  removal_runs_by_folder,
  withhold_links_of_unrecorded_removals,
} from '@/services/backup/snapshot-manifest-builder';

/** A run's manifest, and the full reads the next run still has to compare with the chain. */
export interface ComparedRunManifest {
  readonly manifest: Manifest;
  readonly uncompared_full_reads: Record<string, string>;
}

/**
 * Builds the run's manifest with the deletions that only its full reads show (issue #1165). A run
 * that may not record removals leaves its full reads to be compared by the next one that may.
 */
export async function build_compared_run_manifest(
  chain: RunChain,
  plan: MailboxSyncPlan,
  tally: MailboxSyncTally,
  options: SyncOptions,
): Promise<ComparedRunManifest> {
  const { folders, excluded } = plan.folder_selection;
  const can_record_removals = captured_every_mail_folder(options.folder_filter, {
    completed: Object.keys(tally.new_delta_links).length,
    selected: folders.length,
    excluded,
  });
  if (!can_record_removals) {
    const manifest = build_mailbox_run_manifest(plan, tally, options, undefined);
    return { manifest, uncompared_full_reads: full_reads_to_compare(plan, tally, manifest) };
  }
  const { entries, folders_read_in_full } = tally;
  const { uncompared_full_reads } = plan.resume;
  const reads = { folders, entries, folders_read_in_full, uncompared_full_reads };
  const unreported = await find_unreported_deletions(chain, reads);
  const manifest = build_mailbox_run_manifest(plan, tally, options, unreported);
  return { manifest, uncompared_full_reads: {} };
}

/** The earlier full reads and the run's own. A mailbox without a snapshot has none to compare. */
function full_reads_to_compare(
  plan: MailboxSyncPlan,
  tally: MailboxSyncTally,
  manifest: Manifest,
): Record<string, string> {
  if (plan.chain_rows.summaries.length === 0) return {};
  const read_at = manifest.created_at.toISOString();
  const own = [...tally.folders_read_in_full]
    .filter((folder_id) => tally.new_delta_links[folder_id] !== undefined)
    .map((folder_id) => [folder_id, read_at] as const);
  return { ...plan.resume.uncompared_full_reads, ...Object.fromEntries(own) };
}

/**
 * Builds the run's snapshot manifest from what its folders captured. The saved delta links are
 * carried forward under the links of folders that finished, except where a removal could not be
 * recorded. `unreported` are the deletions only a full read showed; it is undefined when the run may
 * not record any removal.
 */
function build_mailbox_run_manifest(
  plan: MailboxSyncPlan,
  tally: MailboxSyncTally,
  options: SyncOptions,
  unreported: FolderRemovals | undefined,
): Manifest {
  const { folders, excluded: excluded_folders } = plan.folder_selection;
  const advanced_links = withhold_links_of_unrecorded_removals(
    tally.new_delta_links,
    tally.removal_counts,
    count_folders_to_finish(folders, excluded_folders, options.folder_filter),
  );
  // The link of a folder read in full was rejected or found stale. If the read did not finish, the
  // next one has to be full too, or it would not list again what this one missed.
  const kept_links = Object.fromEntries(
    Object.entries(plan.resume.saved_links).filter(([id]) => !tally.folders_read_in_full.has(id)),
  );
  const merged_links = { ...kept_links, ...advanced_links };
  return build_manifest(plan.snapshot, tally.entries, merged_links, {
    previous_total_objects: plan.resume.previous_entry_count,
    object_lock: build_manifest_object_lock_policy(
      options.object_lock_request,
      options.object_lock_policy,
    ),
    mailbox_purpose: plan.mailbox_purpose,
    excluded_folders,
    folders,
    owner_email: options.owner_email,
    owner_display_name: options.owner_display_name,
    ...(unreported && {
      removed_object_ids: [...tally.removed_ids, ...unreported.object_ids],
      removed_object_runs: [
        ...removal_runs_by_folder(folders, tally.removal_counts),
        ...unreported.runs,
      ],
    }),
    unfinished_folder_ids: folders_without_saved_link(tally.entries, advanced_links),
  });
}
