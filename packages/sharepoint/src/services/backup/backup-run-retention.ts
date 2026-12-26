import {
  extend_snapshot_retention,
  with_retention_extension,
} from '@wisecom/atlas-core/services/shared/retention-extension/extend-snapshot-retention';
import { drive_snapshot_references } from '@wisecom/atlas-drive/retention/drive-snapshot-references';
import type {
  HeldOwnerLease,
  SharePointBackupOptions,
  SharePointBackupResult,
} from '@wisecom/atlas-types';
import type { SiteBackupPorts, SiteBackupResume } from '@/services/backup/backup-run-start';
import { sharepoint_manifest_lookup } from '@/services/shared/manifest-lookup';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

/**
 * Locks what the site's newest snapshot reuses until the run's retain-until instant, when the run
 * asked for it, and adds the counts to its result. Runs after the snapshot and cursor are saved.
 */
export async function extend_run_retention(
  ports: Pick<SiteBackupPorts, 'manifests' | 'file_indexes'>,
  lease: HeldOwnerLease,
  start: SiteBackupResume,
  options: SharePointBackupOptions,
  result: SharePointBackupResult,
): Promise<SharePointBackupResult> {
  const { ctx, extension } = start.retention;
  if (extension === undefined) return result;
  const { site_id } = result;
  const outcome = await extend_snapshot_retention(
    {
      ctx,
      lease,
      owner: { workload: 'sharepoint', owner_id: site_id },
      extension,
      force_full: options.force_full === true,
      should_interrupt: () =>
        options.should_interrupt?.() === true || options.abort_signal?.aborted === true,
    },
    drive_snapshot_references({
      ctx,
      keys: SHAREPOINT_KEYS,
      owner_id: site_id,
      manifests: sharepoint_manifest_lookup(ports.manifests),
      read_index_object: (key) => ports.file_indexes.read_index_object_at(ctx, key),
      written: result.snapshot,
      previous_snapshot_id: start.head.manifest?.snapshot_id,
    }),
  );
  return with_retention_extension(result, outcome);
}
