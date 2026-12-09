import type { SharePointSiteConnector, TenantContext } from '@wisecom/atlas-types';
import { create_item_metadata_capture } from '@wisecom/atlas-drive/backup/metadata-capture/item-metadata-capture';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';

/**
 * A run context for pipeline tests. Unset values are inert: an empty connector, context, options,
 * tracking and version collector, and zeroed version stats. The metadata capture defaults to a
 * fresh one over the run's connector, as the pipeline's own default did.
 */
export function make_site_backup_run(overrides: Partial<SiteBackupRun> = {}): SiteBackupRun {
  const connector = overrides.connector ?? ({} as SharePointSiteConnector);
  return {
    connector,
    tenant_id: 'tenant-1',
    site_id: 'site-1',
    snapshot_id: 'snap-1',
    ctx: {} as TenantContext,
    options: {},
    tracking: {
      previous_path_by_file_id: {},
      previous_name_by_file_id: {},
      previous_etag_by_file_id: {},
      previous_kind_by_file_id: {},
    },
    previous_cursor: undefined,
    delta_link_by_drive: {},
    versions: { watermarks: {}, pending: {}, rows: new Map() },
    version_stats: {
      total_versions_stored: 0,
      total_versions_unavailable: 0,
      total_versions_failed: 0,
    },
    ...overrides,
    capture: overrides.capture ?? create_item_metadata_capture(connector),
  };
}
