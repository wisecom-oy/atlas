import type { ArchiveEntrySink } from '@wisecom/atlas-core/services/shared/save-archive/item-save-archive';
import { read_verified_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import {
  UnreadableContentError,
  type ContactManifestEntry,
  type TenantContext,
} from '@wisecom/atlas-types';
import { detect_photo_format } from '@/services/save/contact-photo-format';
import { build_contact_vcard, type VCardPhoto } from '@/services/save/contact-vcard';
import {
  contact_base_path,
  type LeftOutContactObject,
  type SavedContact,
} from '@/services/save/contacts-archive-layout';
import { error_message } from '@/services/shared/error-message';
import { is_record } from '@/services/shared/json-record';

/** What the run has written so far and what it had to leave out. */
export interface ContactExportTally {
  readonly saved: SavedContact[];
  readonly left_out: LeftOutContactObject[];
  photos_saved: number;
}

/** A tally with nothing saved and nothing left out. */
export function empty_contact_tally(): ContactExportTally {
  return { saved: [], left_out: [], photos_saved: 0 };
}

/** Names a contact in a report line. */
export function contact_label(entry: ContactManifestEntry): string {
  return `contact "${entry.display_name ?? entry.contact_id}"`;
}

/**
 * Writes one contact: its vCard with the photo embedded, its stored JSON, and the photo as a file.
 *
 * A contact whose own object cannot be read is left out and recorded. A photo that cannot be read
 * is recorded too, and the contact is still written without it: losing the phone number because
 * the picture is damaged would make the archive worse, not safer. Any other error propagates.
 */
export async function export_contact(
  ctx: TenantContext,
  entry: ContactManifestEntry,
  directory: string,
  tally: ContactExportTally,
  write: ArchiveEntrySink,
): Promise<void> {
  let contact: Readonly<Record<string, unknown>>;
  try {
    contact = await read_contact_json(ctx, entry);
  } catch (err) {
    if (!(err instanceof UnreadableContentError)) throw err;
    tally.left_out.push({ entry, object: 'contact', reason: error_message(err) });
    return;
  }
  const photo = await read_photo(ctx, entry, tally);
  const base = contact_base_path(directory, entry);
  const vcard = `${base}.vcf`;
  const json = `${base}.json`;
  await write(vcard, Buffer.from(build_contact_vcard(contact, photo), 'utf8'));
  await write(json, Buffer.from(JSON.stringify(contact, null, 2), 'utf8'));
  let photo_path: string | undefined;
  if (photo !== undefined) {
    photo_path = `${base}.${photo.format?.extension ?? 'bin'}`;
    await write(photo_path, photo.bytes);
    tally.photos_saved++;
  }
  tally.saved.push({ entry, vcard, json, photo: photo_path });
}

async function read_contact_json(
  ctx: TenantContext,
  entry: ContactManifestEntry,
): Promise<Readonly<Record<string, unknown>>> {
  const bytes = await read_verified_content(ctx, entry.storage_key, entry.checksum);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new UnreadableContentError('stored contact is not valid JSON', { cause: err });
  }
  if (!is_record(parsed)) throw new UnreadableContentError('stored contact is not a JSON object');
  return parsed;
}

/** The contact's photo, or undefined when it has none or the stored one cannot be read. */
async function read_photo(
  ctx: TenantContext,
  entry: ContactManifestEntry,
  tally: ContactExportTally,
): Promise<VCardPhoto | undefined> {
  if (entry.photo_storage_key === undefined) return undefined;
  try {
    const bytes = await read_verified_content(
      ctx,
      entry.photo_storage_key,
      entry.photo_checksum ?? '',
    );
    return { bytes, format: detect_photo_format(bytes) };
  } catch (err) {
    if (!(err instanceof UnreadableContentError)) throw err;
    tally.left_out.push({ entry, object: 'photo', reason: error_message(err) });
    return undefined;
  }
}
