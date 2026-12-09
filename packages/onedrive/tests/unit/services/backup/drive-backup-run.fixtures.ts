import type { OneDriveConnector, TenantContext } from '@wisecom/atlas-types';
import { create_item_metadata_capture } from '@wisecom/atlas-drive/backup/metadata-capture/item-metadata-capture';
import type { DriveBackupRun } from '@/services/backup/drive-backup-run';

/**
 * A run context for pipeline tests. Unset values are inert: an empty connector, context, tracking
 * and version collector, zeroed version stats, no progress and no cancellation. The metadata
 * capture defaults to a fresh one over the run's connector, as the pipeline's own default did.
 */
export function make_drive_backup_run(overrides: Partial<DriveBackupRun> = {}): DriveBackupRun {
  const connector = overrides.connector ?? ({} as OneDriveConnector);
  return {
    connector,
    tenant_id: 'tenant-1',
    owner_id: 'owner-1',
    snapshot_id: 'snap-1',
    ctx: {} as TenantContext,
    tracking_state: {
      previous_path_by_file_id: {},
      previous_name_by_file_id: {},
      previous_etag_by_file_id: {},
      previous_kind_by_file_id: {},
    },
    delta_link_by_drive: {},
    previous_cursor: undefined,
    force_full: false,
    folder_scope: undefined,
    versions: { watermarks: {}, pending: {}, rows: new Map() },
    version_stats: {
      total_versions_stored: 0,
      total_versions_unavailable: 0,
      total_versions_failed: 0,
    },
    on_version_stats_update: () => {},
    progress: undefined,
    control: {},
    ...overrides,
    capture: overrides.capture ?? create_item_metadata_capture(connector),
  };
}
