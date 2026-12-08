import type {
  Manifest,
  OutlookSnapshotSummary,
  ReadableSnapshotSummaries,
} from '@wisecom/atlas-types';
import { build_outlook_aggregates } from '@/services/catalog/outlook-snapshot-aggregates';

/**
 * The summary listing the index would answer for these manifests: each row carries the aggregates
 * the summary path reads, built from its manifest exactly as the writer builds them (#726).
 */
export function summary_listing(
  manifests: readonly Manifest[],
  unreadable_keys: string[] = [],
): ReadableSnapshotSummaries<OutlookSnapshotSummary> {
  const summaries: OutlookSnapshotSummary[] = manifests.map((manifest) => ({
    snapshot_id: manifest.snapshot_id,
    created_at: manifest.created_at,
    manifest_key: `manifests/${manifest.owner_id}/${manifest.snapshot_id}.json`,
    entry_count: manifest.entries.length,
    total_size_bytes: manifest.total_size_bytes,
    owner_id: manifest.owner_id,
    owner_email: manifest.owner_email,
    owner_display_name: manifest.owner_display_name,
    mailbox_purpose: manifest.mailbox_purpose,
    total_objects: manifest.total_objects,
    removed_count: manifest.removed_object_ids?.length ?? 0,
    aggregates: build_outlook_aggregates(manifest),
  }));
  return { summaries, unreadable_keys };
}
