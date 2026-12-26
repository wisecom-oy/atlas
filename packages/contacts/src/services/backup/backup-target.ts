import { availability_probe_of } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { full_snapshot_owner_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';
import type {
  FullSnapshotBackupTally,
  FullSnapshotBackupTarget,
} from '@wisecom/atlas-core/services/backup/full-snapshot-backup-target';
import type {
  ContactFolderRecord,
  ContactManifestEntry,
  ContactsBackupSummary,
  ContactsConnector,
  ContactsDeltaCursor,
  ContactsDeltaCursorRepository,
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  GraphContactFolder,
} from '@wisecom/atlas-types';

import { FOLDER_LOOP_NAMES, folder_loop_steps } from '@/services/backup/backup-folder-loop';
import {
  build_snapshot_manifest,
  CONTACT_CHANGE_RULES,
  new_snapshot_id,
} from '@/services/backup/backup-snapshot';
import { folder_label } from '@/services/shared/folder-label';
import { contact_content_keys } from '@/services/shared/contact-content-keys';
import { contacts_manifest_key } from '@/services/shared/storage-keys';

/** How the shared full-snapshot backup lists, syncs and records a mailbox's contact folders. */
export type ContactsBackupTarget = FullSnapshotBackupTarget<
  ContactsSnapshotManifest,
  ContactManifestEntry,
  GraphContactFolder,
  ContactFolderRecord,
  ContactsDeltaCursor,
  ContactsBackupSummary
>;

/** The summary of a run cancelled before it read anything. */
function empty_summary(): ContactsBackupSummary {
  return {
    folders_scanned: 0,
    contacts_changed: 0,
    contacts_removed: 0,
    objects_stored: 0,
    snapshot_created: false,
    errors: [],
    warnings: [],
    healthy: true,
  };
}

/** The shared tally in the contacts summary's names. */
function summarize(tally: FullSnapshotBackupTally<GraphContactFolder>): ContactsBackupSummary {
  return {
    folders_scanned: tally.scanned,
    contacts_changed: tally.changed,
    contacts_removed: tally.removed,
    objects_stored: tally.objects_stored,
    snapshot_created: tally.snapshot_created,
    ...(tally.no_snapshot_reason !== undefined
      ? { no_snapshot_reason: tally.no_snapshot_reason }
      : {}),
    errors: tally.errors,
    warnings: tally.warnings,
    healthy: tally.healthy,
    ...(tally.unreadable_keys.length > 0 ? { unreadable_keys: [...tally.unreadable_keys] } : {}),
  };
}

function record_of(folder: GraphContactFolder): ContactFolderRecord {
  return { folder_id: folder.id, display_name: folder.display_name, path: folder.path };
}

/**
 * The contacts backup target: every listed contact folder is read. A folder the previous snapshot
 * holds that the listing leaves out is read directly before its contacts are recorded as removed
 * (#1131).
 */
export function contacts_backup_target(
  connector: ContactsConnector,
  manifests: ContactsManifestRepository,
  cursors: ContactsDeltaCursorRepository,
): ContactsBackupTarget {
  return {
    names: FOLDER_LOOP_NAMES,
    probe_of: (mailbox) => availability_probe_of(connector, mailbox),
    store: {
      load_cursor: (ctx, mailbox_id) => cursors.load(ctx, mailbox_id),
      links_of: (cursor) => cursor.delta_link_by_folder,
      snapshot_id_of: (cursor) => cursor.snapshot_id,
      build_cursor: ({ mailbox_id, links, updated_at, head_snapshot_id }) => ({
        mailbox_id,
        delta_link_by_folder: links,
        updated_at,
        ...(head_snapshot_id !== undefined ? { snapshot_id: head_snapshot_id } : {}),
      }),
      save_cursor: (ctx, cursor) => cursors.save(ctx, cursor),
      find_latest: (ctx, mailbox_id) => manifests.find_latest_readable(ctx, mailbox_id),
      save_manifest: (ctx, manifest, lease) => manifests.save(ctx, manifest, lease),
    },
    containers: {
      list: (tenant_id, mailbox_id) =>
        connector.list_contact_folders(full_snapshot_owner_ref({ tenant_id, mailbox_id })),
      find_unlisted: (tenant_id, mailbox_id, folder_id) =>
        connector.find_contact_folder(
          full_snapshot_owner_ref({ tenant_id, mailbox_id }),
          folder_id,
        ),
      progress_label: folder_label,
      record_of,
      container_records_of: (manifest) => manifest.folders,
      record_id_of: (record) => record.folder_id,
    },
    entry_changes: CONTACT_CHANGE_RULES,
    manifest_key: contacts_manifest_key,
    content_keys_of: contact_content_keys,
    build_loop_steps: (run) => folder_loop_steps({ ...run, connector }),
    new_snapshot_id,
    build_manifest: build_snapshot_manifest,
    summarize,
    empty_summary,
  };
}
