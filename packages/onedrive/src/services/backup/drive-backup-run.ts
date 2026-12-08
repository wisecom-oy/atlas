import type {
  BackupProgressReporter,
  OneDriveConnector,
  OperationControlOptions,
  TenantContext,
} from '@wisecom/atlas-types';
import type { FailedItemLedger } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import type { DriveItemMetadataCapture } from '@wisecom/atlas-drive/backup/metadata-capture/item-metadata-capture';
import type { DriveTrackingState, VersionStats } from '@/services/backup/delta-item-processor';
import type { RunVersionCollector } from '@/services/versioning/version-sync';

/** Which owner and snapshot a run writes, and under which tenant. */
export interface DriveRunIdentity {
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly snapshot_id: string;
}

/** The cursor a run resumes from: the delta link per drive and the failed-item ledger. */
export type DriveResumeCursor =
  | { delta_link_by_drive: Record<string, string>; failed_items?: FailedItemLedger | undefined }
  | undefined;

/**
 * The values one OneDrive backup run carries unchanged through every layer of its scan, built
 * once by `open_backup_run`. The mutable members (tracking, delta links, version collector and stats)
 * are the run's own objects, shared by reference, so every layer updates the same state.
 */
export interface DriveBackupRun extends DriveRunIdentity {
  readonly connector: OneDriveConnector;
  readonly ctx: TenantContext;
  readonly tracking_state: DriveTrackingState;
  /**
   * Advanced per drive as the scan finishes it. The caller saves it after the snapshot manifest and
   * version index, or after the version index alone when the run wrote no snapshot.
   */
  readonly delta_link_by_drive: Record<string, string>;
  readonly previous_cursor: DriveResumeCursor;
  /** Ignores the saved delta links and enumerates every drive in full. */
  readonly force_full: boolean;
  readonly folder_scope: string | undefined;
  readonly versions: RunVersionCollector;
  readonly version_stats: VersionStats;
  readonly on_version_stats_update: (stored: number, unavailable: number, failed: number) => void;
  readonly progress: BackupProgressReporter | undefined;
  readonly control: OperationControlOptions;
  readonly capture: DriveItemMetadataCapture;
}
