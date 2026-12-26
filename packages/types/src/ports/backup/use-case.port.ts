import type { Manifest } from '@/domain/outlook/manifest';
import type { Snapshot } from '@/domain/shared/snapshot';
import type { OperationCost } from '@/domain/graph/cost';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { ExcludedFolder } from '@/ports/outlook/connector.port';
import type { AtlasErrorCode } from '@/errors/atlas-errors';

export type BackupSyncMode = 'full' | 'incremental' | 'initial';
export type ObjectLockMode = 'GOVERNANCE' | 'COMPLIANCE';

/**
 * Why a run that completed cleanly created no snapshot.
 *
 * `no_content` means the resource holds nothing to protect and no snapshot exists for it, so
 * there is no recovery point at all. `no_changes` means content is there and nothing about it
 * moved since the last run. Both produced an identical empty result before, which told a
 * consumer that an empty site was backed up when nothing could be restored from it (issue #405).
 *
 * Never set on an interrupted or unhealthy run: a failed item still counts as processed, so a
 * run whose items all failed did have changes that did not land, and `errors` and `healthy`
 * describe that rather than either reason here. A run whose only failure was extending retention
 * keeps its reason, since it had no change to land.
 */
export type NoSnapshotReason = 'no_content' | 'no_changes';

/**
 * Requested Object Lock protection for the objects a run writes. Any policy carrying
 * `retain_until` is enforced fail-closed by the storage adapter: a bucket without
 * versioning or Object Lock, or one that cannot honour the mode, rejects the write
 * rather than storing unprotected data.
 */
export interface ObjectLockPolicy {
  readonly mode?: ObjectLockMode | undefined;
  readonly retain_until?: string | undefined;
}

export interface ObjectLockRequest {
  readonly mode?: ObjectLockMode | undefined;
  readonly retention_days?: number | undefined;
  /**
   * Also locks everything the newest snapshot references until the run's retain-until instant,
   * including content an earlier run stored. Needs `retention_days`. The instant is then rounded up
   * by at most 30 days, or by `retention_days` when that is less, so that most runs find it set. A
   * lock in force is never shortened and keeps its mode.
   */
  readonly extend_retention?: boolean | undefined;
}

/** What a run with `extend_retention` did to the objects its newest snapshot references. */
export interface RetentionExtensionReport {
  /** Objects whose retention the run extended. */
  readonly extended: number;
  /** Objects the run looked at that were already locked long enough. */
  readonly already_sufficient: number;
  /** Objects not known to be locked long enough. The run is then not healthy. */
  readonly failed: number;
  /**
   * True when the run looked at every object the snapshot references. False when an earlier run had
   * already locked the content for long enough: only manifests, indexes and content that is new to
   * the snapshot are then looked at and counted.
   */
  readonly checked_all_content: boolean;
}

export interface BackupProgressReporter {
  set_status(message: string): void;
  mark_active(index: number): void;
  update_active(index: number, processed: number, rate: number, eta_seconds: number): void;
  update_paging(index: number, items_fetched: number, rate: number, eta_seconds: number): void;
  /** Sets a row's item total once known (e.g. after a delta fetch reveals the count). */
  set_row_total?(index: number, total_items: number): void;
  mark_done(index: number, stored: number, deduped: number, attachments: number): void;
  /** Marks a row up to date without counters (e.g. an incremental delta with no changes). */
  mark_synced?(index: number): void;
  mark_all_pending_interrupted(): void;
  mark_error(index: number, message: string): void;
  update_total(
    global_processed: number,
    global_total: number,
    rate: number,
    eta_seconds: number,
  ): void;
  finish(actual_total?: number): void;
}

export interface SyncOptions extends OperationControlOptions {
  /** Back up only these folders. Omit it to back up every folder; an empty list is refused. */
  readonly folder_filter?: string[] | undefined;
  readonly force_full?: boolean | undefined;
  readonly page_size?: number | undefined;
  readonly object_lock_policy?: ObjectLockPolicy | undefined;
  readonly object_lock_request?: ObjectLockRequest | undefined;
  readonly progress?: BackupProgressReporter | undefined;
  readonly create_progress?:
    | ((
        folders: { name: string; total_items: number }[],
        mode: BackupSyncMode,
      ) => BackupProgressReporter)
    | undefined;
  readonly should_force_stop?: (() => boolean) | undefined;
  readonly owner_email?: string | undefined;
  readonly owner_display_name?: string | undefined;
  /**
   * Skip Junk Email. Junk is captured by default: it is evidence during a
   * phishing or BEC investigation, and a backup that drops it cannot answer
   * whether a message ever arrived.
   */
  readonly exclude_junk?: boolean | undefined;
  /**
   * Also back up the Exchange Recoverable Items subtree: hard-deleted mail and
   * items retained only by a litigation hold or retention policy. Off by
   * default because on a mailbox under hold it can rival the mailbox in size.
   */
  readonly include_recoverable_items?: boolean | undefined;
}

/**
 * A folder whose sync failed as a whole. It kept its previous delta link, so the next backup reads
 * its changes again (issue #869).
 */
export interface FolderFailure {
  readonly folder_id: string;
  readonly folder_path: string;
  /** The failure's message, as in `folder_errors`. */
  readonly message: string;
  /** The Atlas code of the failure, or undefined for an error Atlas did not classify. */
  readonly code?: AtlasErrorCode | undefined;
  /**
   * True for a Graph call that spent its retry budget (`ATLAS_GRAPH_UNAVAILABLE` or
   * `ATLAS_THROTTLED`): Microsoft 365 was unavailable, not the folder at fault.
   */
  readonly transient: boolean;
}

export interface BackupSyncSummary {
  readonly stored: number;
  readonly deduplicated: number;
  readonly attachments_stored: number;
  readonly processed: number;
  readonly folder_errors: string[];
  /** The folders among `folder_errors` that failed as a whole, with the code of each failure. */
  readonly folder_failures: FolderFailure[];
  readonly warnings: string[];
  readonly interrupted: boolean;
  readonly completed_folder_count: number;
  readonly total_folder_count: number;
  readonly elapsed_ms: number;
  /** Folders this run did not capture, with why. */
  readonly excluded_folders: ExcludedFolder[];
  /**
   * Messages stored without their reactions because Graph could not return them. Those
   * reactions are read again only when the message changes.
   */
  readonly reactions_not_captured: number;
  /**
   * Manifests of this mailbox that could not be read, by storage key. The run built on the newest
   * readable manifest instead; present only when one was skipped (issue #631).
   */
  readonly unreadable_keys?: string[] | undefined;
}

export interface SyncResult {
  readonly snapshot: Snapshot;
  readonly manifest: Manifest;
  readonly mode: BackupSyncMode;
  readonly summary: BackupSyncSummary;
  readonly interrupted: boolean;
  /**
   * False when the run was cancelled before it read any folder. `snapshot` and `manifest` are then
   * placeholders that were never stored, `mode` is not meaningful, and no delta link moved.
   */
  readonly snapshot_stored?: boolean;
  /** What the run did to reused objects; present when it asked for `extend_retention`. */
  readonly retention_extension?: RetentionExtensionReport | undefined;
  /** Graph API cost for this operation. Present when called via the SDK; absent via CLI. */
  readonly graph_cost?: OperationCost;
}

export interface BackupUseCase {
  /** Runs a full or incremental backup; `owner_id` is the mailbox owner's Entra object ID (storage partition). */
  sync_mailbox(tenant_id: string, owner_id: string, options?: SyncOptions): Promise<SyncResult>;
}
