import { is_full_snapshot_run_fatal } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-run-fatal';
import { full_snapshot_target_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';
import { refused_item } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import {
  read_content_to_restore,
  throw_if_storage_read_failed,
} from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import type { ContactManifestEntry, TenantContext } from '@wisecom/atlas-types';

import type { EntryOutcome, RestoreWriteDeps } from '@/services/restore/restore-contact-writer';
import type { PendingPhoto } from '@/services/restore/target-folder-contacts';
import { assert_checksum } from '@/services/shared/content-objects';
import { photo_state_property } from '@/services/shared/source-tag';

/** The verified photo bytes, or the reason the stored photo cannot be used. */
export type PhotoRead =
  { readonly photo: Buffer | undefined } | { readonly photo: undefined; readonly error: unknown };

/**
 * Reads and checksums the stored photo before anything is written to the mailbox. A storage failure
 * is thrown: it says nothing about the photo, and the contact must not be created without it.
 */
export async function read_photo(
  ctx: TenantContext,
  entry: ContactManifestEntry,
): Promise<PhotoRead> {
  if (entry.photo_storage_key === undefined) return { photo: undefined };
  try {
    const photo = await read_content_to_restore(ctx, entry.photo_storage_key);
    assert_checksum(ctx, photo, entry.photo_checksum ?? '', 'Contact photo');
    return { photo };
  } catch (err) {
    throw_if_storage_read_failed(err);
    return { photo: undefined, error: err };
  }
}

/**
 * Marks a contact's photo as written, so later restores leave it alone. A failure is returned, not
 * thrown: the photo is on the contact, and the next restore finds it there and marks it. After an
 * accepted write a refusal is the contact's own (issue #1161). Without one it may be a missing
 * grant, so it is thrown for the restore loop to judge.
 */
export async function mark_photo_written(
  deps: RestoreWriteDeps,
  folder_id: string,
  contact_id: string,
  after_accepted_write: boolean,
): Promise<{ readonly unmarked_photo_error?: unknown }> {
  try {
    await deps.connector.update_contact(full_snapshot_target_ref(deps), folder_id, contact_id, {
      singleValueExtendedProperties: [photo_state_property('written')],
    });
    return {};
  } catch (err) {
    const failure = after_accepted_write ? refused_item(err) : err;
    if (is_full_snapshot_run_fatal(failure)) throw failure;
    return { unmarked_photo_error: failure };
  }
}

/**
 * Finishes the photo of a contact an earlier restore created without it (issue #1134). Only the
 * photo and its state tag are written, so whatever the user changed on the contact stays. A
 * contact that got a photo meanwhile, from the user or from an upload whose mark was lost, keeps
 * that photo.
 */
export async function complete_pending_photo(
  deps: RestoreWriteDeps,
  entry: ContactManifestEntry,
  folder_id: string,
  pending: PendingPhoto,
): Promise<EntryOutcome> {
  if (entry.photo_storage_key === undefined) return { status: 'skipped' };
  let uploaded: boolean;
  try {
    uploaded = await upload_unless_photo_exists(deps, entry, folder_id, pending);
  } catch (err) {
    throw_if_storage_read_failed(err);
    // Nothing was accepted for this contact yet, so the loop tells its refusal from a missing grant.
    if (is_full_snapshot_run_fatal(err)) throw err;
    return { status: 'skipped', photo_error: err };
  }
  const marked = await mark_photo_written(deps, folder_id, pending.contact_id, uploaded);
  return { status: uploaded ? 'restored' : 'skipped', ...marked };
}

/**
 * Uploads the stored photo to a contact that has none, and says whether it did. An attachment that
 * Graph does not return as a photo may still be one, since Graph also answers 404 during incidents,
 * so nothing is uploaded over it.
 */
async function upload_unless_photo_exists(
  deps: RestoreWriteDeps,
  entry: ContactManifestEntry,
  folder_id: string,
  pending: PendingPhoto,
): Promise<boolean> {
  const mailbox = full_snapshot_target_ref(deps);
  const { contact_id } = pending;
  if (pending.may_have_photo) {
    const held = await deps.connector.fetch_contact_photo(mailbox, folder_id, contact_id);
    if (held !== undefined) return false;
    throw new Error('the contact has an attachment that Microsoft Graph did not return as a photo');
  }
  const stored = await read_photo(deps.ctx, entry);
  if ('error' in stored) throw stored.error;
  if (stored.photo === undefined) return false;
  await deps.connector.upload_contact_photo(mailbox, folder_id, contact_id, stored.photo);
  return true;
}
