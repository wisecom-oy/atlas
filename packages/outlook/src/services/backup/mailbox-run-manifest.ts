import { build_manifest_object_lock_policy } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import type { Manifest, SyncOptions } from '@wisecom/atlas-types';
import type { MailboxSyncPlan } from '@/services/backup/mailbox-sync-plan';
import type { MailboxSyncTally } from '@/services/backup/mailbox-folder-sync-loop';
import {
  build_manifest,
  count_folders_to_finish,
  folders_without_saved_link,
  removal_runs_by_folder,
  select_recordable_removals,
  withhold_links_of_unrecorded_removals,
} from '@/services/backup/snapshot-manifest-builder';

/**
 * Builds the run's snapshot manifest from what its folders captured. The saved delta links are
 * carried forward under the links of folders that finished, except where a removal could not be
 * recorded.
 */
export function build_mailbox_run_manifest(
  plan: MailboxSyncPlan,
  tally: MailboxSyncTally,
  options: SyncOptions,
): Manifest {
  const { folders, excluded: excluded_folders } = plan.folder_selection;
  const advanced_links = withhold_links_of_unrecorded_removals(
    tally.new_delta_links,
    tally.removal_counts,
    count_folders_to_finish(folders, excluded_folders, options.folder_filter),
  );
  const merged_links = { ...plan.resume.saved_links, ...advanced_links };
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
    removed_object_ids: select_recordable_removals(tally.removed_ids, options.folder_filter, {
      completed: Object.keys(tally.new_delta_links).length,
      selected: folders.length,
      excluded: excluded_folders,
    }),
    removed_object_runs: removal_runs_by_folder(folders, tally.removal_counts),
    unfinished_folder_ids: folders_without_saved_link(tally.entries, advanced_links),
  });
}
