import { full_snapshot_target_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';
import type {
  FullSnapshotRestoreEntrySteps,
  FullSnapshotRestoreRun,
  FullSnapshotRestoreTarget,
  RestoreContainerMapping,
} from '@wisecom/atlas-core/services/restore/full-snapshot-restore-target';
import type {
  ContactFolderRecord,
  ContactManifestEntry,
  ContactsConnector,
  ContactsManifestRepository,
  ContactsSnapshotManifest,
} from '@wisecom/atlas-types';

import {
  type EntryOutcome,
  restore_entry,
  type RestoreWriteDeps,
} from '@/services/restore/restore-contact-writer';
import { folders_holding, map_source_folders } from '@/services/restore/restore-folder-mapper';
import {
  index_target_contacts,
  type TargetFolderContacts,
} from '@/services/restore/target-folder-contacts';
import { error_message } from '@/services/shared/error-message';

/** How the shared full-snapshot restore reads, maps and writes a contacts snapshot. */
export type ContactsRestoreTarget = FullSnapshotRestoreTarget<
  ContactsSnapshotManifest,
  ContactManifestEntry,
  ContactFolderRecord,
  TargetFolderContacts,
  EntryOutcome
>;

function describe_entry(entry: ContactManifestEntry): string {
  const label = entry.display_name
    ? `${entry.display_name} (${entry.contact_id})`
    : entry.contact_id;
  return `Contact ${label}`;
}

/** What went wrong with a contact's photo, as one line; none for a contact that is complete. */
function photo_error_lines(entry: ContactManifestEntry, outcome: EntryOutcome): string[] {
  const { photo_error, unmarked_photo_error } = outcome;
  if (photo_error !== undefined) {
    const state =
      outcome.status === 'restored'
        ? 'restored without its photo'
        : 'is already restored, but its photo is still missing';
    return [`${describe_entry(entry)} ${state}: ${error_message(photo_error)}`];
  }
  if (unmarked_photo_error === undefined) return [];
  const reason = error_message(unmarked_photo_error);
  return [`${describe_entry(entry)} has its photo, but it was not marked as complete: ${reason}`];
}

/**
 * Writes one contact, and records a created contact's source id so a later entry with the same
 * id in this run is skipped.
 */
async function restore_and_record_entry(
  deps: RestoreWriteDeps,
  entry: ContactManifestEntry,
  folder_id: string,
  existing: TargetFolderContacts,
): Promise<EntryOutcome> {
  const outcome = await restore_entry(deps, entry, folder_id, existing);
  if (outcome.status === 'restored') existing.source_ids.add(entry.contact_id);
  return outcome;
}

/**
 * The per-contact steps of one run: index a target folder, then write each contact into it.
 *
 * The index is built against every contact id of the snapshot, not only the entries restored: an
 * original contact the snapshot holds is matched by id, never by content, whichever entries a
 * selected-contact restore picked.
 */
function contact_restore_steps(
  connector: ContactsConnector,
  run: FullSnapshotRestoreRun<ContactsSnapshotManifest>,
): FullSnapshotRestoreEntrySteps<ContactManifestEntry, TargetFolderContacts, EntryOutcome> {
  const deps: RestoreWriteDeps = {
    ctx: run.ctx,
    connector,
    tenant_id: run.tenant_id,
    target_mailbox_id: run.target_mailbox_id,
  };
  const snapshot_ids = new Set(run.manifest.entries.map((entry) => entry.contact_id));
  return {
    container_of: (entry) => entry.folder_id,
    list_existing: async (folder_id) =>
      index_target_contacts(
        await connector.list_folder_contacts(full_snapshot_target_ref(run), folder_id),
        snapshot_ids,
      ),
    restore_entry: (entry, folder_id, existing) =>
      restore_and_record_entry(deps, entry, folder_id, existing),
    describe_entry,
    partial_error_lines: photo_error_lines,
  };
}

/**
 * The contacts restore target: folders map by their name path onto the target mailbox, parents
 * first, and a contact is skipped when the target folder already holds it by id or by content.
 */
export function contacts_restore_target(
  connector: ContactsConnector,
  manifests: ContactsManifestRepository,
): ContactsRestoreTarget {
  return {
    names: { workload: 'contacts', item: 'contact', items: 'contacts', container: 'folder' },
    selector: { id_of: (entry) => entry.contact_id, noun: 'contact' },
    find_manifest: (ctx, mailbox_id, snapshot_id) =>
      manifests.find_by_snapshot(ctx, mailbox_id, snapshot_id),
    containers_of: (manifest) => manifest.folders,
    containers_holding: folders_holding,
    map_containers: async (target_mailbox, folders): Promise<RestoreContainerMapping> => {
      const mapping = await map_source_folders(connector, target_mailbox, folders);
      return {
        target_by_source: mapping.target_by_source,
        created: mapping.folders_created,
        errors: mapping.errors,
      };
    },
    build_entry_steps: (run) => contact_restore_steps(connector, run),
  };
}
