import type { FullSnapshotManifestInput } from '@wisecom/atlas-core/services/backup/full-snapshot-backup-target';
import {
  new_full_snapshot_id,
  type EntryChangeRules,
} from '@wisecom/atlas-core/services/backup/full-snapshot-entry-changes';
import type {
  ContactFolderRecord,
  ContactManifestEntry,
  ContactsSnapshotManifest,
} from '@wisecom/atlas-types';

/** How two entries of one contact compare: changed when its folder, body or photo moved. */
export const CONTACT_CHANGE_RULES: EntryChangeRules<ContactManifestEntry> = {
  id_of: (entry) => entry.contact_id,
  container_of: (entry) => entry.folder_id,
  storage_key_of: (entry) => entry.storage_key,
  same_side_objects: (prior, entry) => prior.photo_storage_key === entry.photo_storage_key,
};

/** Builds a snapshot id of the form `ct-snap-<ms>-<hex>`. */
export function new_snapshot_id(now_ms: number): string {
  return new_full_snapshot_id('ct-snap-', now_ms);
}

/** Assembles a full, self-contained manifest from the final entry set. */
export function build_snapshot_manifest(
  input: FullSnapshotManifestInput<ContactManifestEntry, ContactFolderRecord>,
): ContactsSnapshotManifest {
  const total_size_bytes = input.entries.reduce(
    (sum, entry) => sum + entry.size_bytes + (entry.photo_size_bytes ?? 0),
    0,
  );
  return {
    id: input.snapshot_id,
    tenant_id: input.tenant_id,
    mailbox_id: input.mailbox_id,
    snapshot_id: input.snapshot_id,
    created_at: input.created_at.toISOString(),
    total_contacts: input.entries.length,
    total_size_bytes,
    folders: [...input.containers],
    entries: [...input.entries],
    ...(input.object_lock ? { object_lock: input.object_lock } : {}),
  };
}
