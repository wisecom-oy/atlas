import type { CalendarEventEntry } from '@wisecom/atlas-types';

/** Every content key an event's manifest entry references: its body and its attachments. */
export function event_content_keys(entry: CalendarEventEntry): string[] {
  return [entry.storage_key, ...(entry.attachments ?? []).map(({ storage_key }) => storage_key)];
}
