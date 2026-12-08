import type {
  SharePointBackupOptions,
  SharePointDeltaCursor,
  SharePointSiteConnector,
  TenantContext,
} from '@wisecom/atlas-types';
import type { DriveItemMetadataCapture } from '@wisecom/atlas-drive/backup/metadata-capture/item-metadata-capture';
import type {
  FileTrackingState,
  VersionStatsState,
} from '@/services/backup/library-item-processor';
import type { RunVersionCollector } from '@/services/versioning/version-sync';

/** Which site and snapshot a run writes, and under which tenant. */
export interface SiteRunIdentity {
  readonly tenant_id: string;
  readonly site_id: string;
  readonly snapshot_id: string;
}

/**
 * The values one SharePoint site backup carries unchanged through every layer of its library scan,
 * built once by `open_backup_run`. The mutable members (tracking, delta links, version collector and
 * stats) are the run's own objects, shared by reference, so every layer updates the same state.
 */
export interface SiteBackupRun extends SiteRunIdentity {
  readonly connector: SharePointSiteConnector;
  readonly ctx: TenantContext;
  /** The caller's options: `force_full`, cancellation and progress are read from here. */
  readonly options: SharePointBackupOptions;
  readonly tracking: FileTrackingState;
  readonly previous_cursor: SharePointDeltaCursor | undefined;
  /**
   * Advanced per library as the scan finishes it. The caller saves it after the snapshot manifest
   * and version index, or after the version index alone when the run wrote no snapshot.
   */
  readonly delta_link_by_drive: Record<string, string>;
  readonly versions: RunVersionCollector;
  readonly version_stats: VersionStatsState;
  readonly capture: DriveItemMetadataCapture;
}
