import type { ManifestEntry } from '@wisecom/atlas-types';

/** Every content key a message's manifest entry references: its body and legacy attachments. */
export function message_content_keys(entry: ManifestEntry): string[] {
  return [entry.storage_key, ...(entry.attachments ?? []).map(({ storage_key }) => storage_key)];
}
