import type {
  CalendarManifestRepository,
  CalendarSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import type { PrunableSnapshot } from '@wisecom/atlas-core/services/retention/complete-snapshot-prune-target';
import { full_snapshot_prune_target } from '@wisecom/atlas-core/services/retention/full-snapshot-prune-target';
import type { SnapshotPruneTarget } from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import {
  calendar_attachment_prefix,
  calendar_data_prefix,
  calendar_manifest_prefix,
} from '@/services/shared/storage-keys';

/** One mailbox's calendar snapshots as the prune sees them, by the mailbox's normalized id. */
export function calendar_prune_target(
  ctx: TenantContext,
  manifests: CalendarManifestRepository,
  mailbox: string,
): SnapshotPruneTarget<PrunableSnapshot<CalendarSnapshotManifest>> {
  return full_snapshot_prune_target({
    label: 'Calendar',
    ctx,
    mailbox_id: mailbox,
    manifests,
    manifest_prefix: calendar_manifest_prefix(mailbox),
    content_prefixes: [calendar_data_prefix(mailbox), calendar_attachment_prefix(mailbox)],
    references_of: (manifest) =>
      manifest.entries.flatMap((entry) => [
        entry.storage_key,
        ...(entry.attachments ?? []).map((attachment) => attachment.storage_key),
      ]),
  });
}
