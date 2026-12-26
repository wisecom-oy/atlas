import type { ContactManifestEntry } from '@wisecom/atlas-types';

/** Every content key a contact's manifest entry references: its body and its photo. */
export function contact_content_keys(entry: ContactManifestEntry): (string | undefined)[] {
  return [entry.storage_key, entry.photo_storage_key];
}
