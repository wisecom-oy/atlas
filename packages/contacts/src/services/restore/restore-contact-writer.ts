import { full_snapshot_target_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';
import { refused_item } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { read_content_to_restore } from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import type { ContactManifestEntry, ContactsConnector, TenantContext } from '@wisecom/atlas-types';

import {
  complete_pending_photo,
  mark_photo_written,
  read_photo,
} from '@/services/restore/restore-pending-photo';
import {
  is_already_present,
  type TargetFolderContacts,
} from '@/services/restore/target-folder-contacts';
import { assert_checksum } from '@/services/shared/content-objects';
import { is_record } from '@/services/shared/json-record';
import { is_full_snapshot_run_fatal } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-run-fatal';
import { photo_state_property, source_tag_property } from '@/services/shared/source-tag';

/** Graph-owned fields that Graph rejects or regenerates on create. */
const READ_ONLY_FIELDS: Readonly<Record<string, true>> = {
  id: true,
  parentFolderId: true,
  createdDateTime: true,
  lastModifiedDateTime: true,
  changeKey: true,
};

export interface RestoreWriteDeps {
  readonly ctx: TenantContext;
  readonly connector: ContactsConnector;
  readonly tenant_id: string;
  readonly target_mailbox_id: string;
}

/**
 * A restored contact whose photo failed still counts as restored; `photo_error` says why. On a
 * skipped contact it says why a photo an earlier run left out is still missing.
 * `unmarked_photo_error` says why a photo that is on the contact was not marked as written.
 */
export interface EntryOutcome {
  readonly status: 'skipped' | 'restored';
  readonly photo_error?: unknown;
  readonly unmarked_photo_error?: unknown;
}

async function read_contact(
  ctx: TenantContext,
  entry: ContactManifestEntry,
): Promise<Readonly<Record<string, unknown>>> {
  const bytes = await read_content_to_restore(ctx, entry.storage_key);
  assert_checksum(ctx, bytes, entry.checksum, 'Contact object');
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  if (!is_record(parsed)) throw new Error('Contact object is not a JSON object');
  return parsed;
}

/**
 * The create payload: the stored contact without Graph-owned fields, tagged with its source id. A
 * contact with a photo to come says so from the start, so a run that stops before the upload
 * leaves a contact the next restore can finish.
 */
function restore_payload(
  contact: Readonly<Record<string, unknown>>,
  entry: ContactManifestEntry,
): Record<string, unknown> {
  const payload = Object.fromEntries(
    Object.entries(contact).filter(
      ([field]) => !field.startsWith('@') && READ_ONLY_FIELDS[field] !== true,
    ),
  );
  payload['singleValueExtendedProperties'] = [
    source_tag_property(entry.contact_id),
    ...(entry.photo_storage_key === undefined ? [] : [photo_state_property('pending')]),
  ];
  return payload;
}

/**
 * Restores one manifest entry into a target folder. An entry already present (see
 * `is_already_present`) is skipped, so restore never overwrites existing data. The created
 * contact is tagged with its source contact id so a rerun skips it. The photo is verified before
 * the contact is created; a bad stored photo or a failed upload still restores the contact and
 * is returned as `photo_error`. The contact then keeps its pending photo tag, and a rerun finishes
 * the photo instead of skipping the contact (see `complete_pending_photo`). A failure of storage
 * throws a `StorageReadFailure`, always before the contact is created.
 */
export async function restore_entry(
  deps: RestoreWriteDeps,
  entry: ContactManifestEntry,
  folder_id: string,
  existing: TargetFolderContacts,
): Promise<EntryOutcome> {
  const pending = existing.pending_photos.get(entry.contact_id);
  if (pending !== undefined) {
    existing.pending_photos.delete(entry.contact_id);
    return complete_pending_photo(deps, entry, folder_id, pending);
  }
  const contact = await read_contact(deps.ctx, entry);
  if (is_already_present(existing, entry.contact_id, contact)) return { status: 'skipped' };
  const photo = await read_photo(deps.ctx, entry);

  const payload = restore_payload(contact, entry);
  const contact_id = await deps.connector.create_contact(
    full_snapshot_target_ref(deps),
    folder_id,
    payload,
  );
  if ('error' in photo) return { status: 'restored', photo_error: photo.error };
  if (photo.photo === undefined) return { status: 'restored' };
  try {
    await deps.connector.upload_contact_photo(
      full_snapshot_target_ref(deps),
      folder_id,
      contact_id,
      photo.photo,
    );
  } catch (err) {
    const failure = refused_item(err);
    if (is_full_snapshot_run_fatal(failure)) throw failure;
    return { status: 'restored', photo_error: failure };
  }
  return { status: 'restored', ...(await mark_photo_written(deps, folder_id, contact_id, true)) };
}
