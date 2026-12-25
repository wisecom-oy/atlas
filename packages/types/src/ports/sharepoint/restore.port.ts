import type { OutcomeUnknownFile } from '@/ports/drive/outcome-unknown-file.port';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type {
  DriveSharingRestoreOptions,
  DriveSharingRestoreSummary,
} from '@/ports/drive/sharing-restore.port';
import type { ChainReadOptions, ChainReadReport } from '@/ports/shared/chain-read.port';
import type { DriveFolderColorRestoreSummary } from '@/ports/drive/folder-color.port';

export type SharePointRestoreConflictBehavior = 'replace' | 'rename' | 'fail';

export interface SharePointRestoreOptions
  extends OperationControlOptions, DriveSharingRestoreOptions, ChainReadOptions {
  readonly snapshot_id: string;
  /**
   * Site to restore into, as a site ID. The SDK and the CLI also take a site URL or
   * `hostname:/sites/<name>` and resolve it in the tenant the restore writes to. Defaults to the
   * source site.
   */
  readonly target_site_id?: string;
  /** Only restore specific files (by file ID or full path). An empty list is refused. */
  readonly file_filter?: string[];
  readonly conflict_behavior?: SharePointRestoreConflictBehavior;
  /**
   * Folder to restore under, created when missing. Absent means a generated `Restore-{timestamp}`
   * root in each destination library.
   */
  readonly destination?: string;
  /** Restore to the original paths instead of nesting under a restore root. */
  readonly in_place?: boolean;
  /** Renames the restored file. Rejected unless the restore resolves to exactly one file. */
  readonly rename_to?: string;
}

/**
 * Permission and folder colour outcomes are reported in the {@link DriveSharingRestoreSummary} and
 * {@link DriveFolderColorRestoreSummary} fields, never in `errors`.
 */
export interface SharePointRestoreResult
  extends DriveSharingRestoreSummary, DriveFolderColorRestoreSummary, ChainReadReport {
  readonly snapshot_id: string;
  readonly files_restored: number;
  readonly folders_created: number;
  readonly files_skipped: number;
  readonly errors: string[];
  /**
   * Files whose upload may have committed although it failed: a `5xx`, a timeout or a dropped
   * connection after the request that creates the file was sent. Check the target before restoring
   * them again. Graph's refusals (`400`, `403`, `404`, `409`, `413`) are never listed here.
   */
  readonly outcome_unknown: OutcomeUnknownFile[];
  readonly interrupted: boolean;
  /** Damaged manifests outside the snapshot's chain, by key: reported, not needed (issue #631). */
  readonly unreadable_keys?: string[] | undefined;
  /**
   * File filter values that matched no file while other values did. The run is partial, and the
   * CLI exits 2 (issue #707). A filter that matched no file at all rejects with NotFoundError.
   */
  readonly unmatched_file_filters?: string[] | undefined;
}

export interface SharePointRestoreUseCase {
  /**
   * Restores files from a SharePoint snapshot back to the site's document libraries.
   *
   * Rejects with WrongPassphraseError when the data key does not unwrap, before anything is
   * written. A stored object that is missing, fails AES-GCM authentication, or mismatches its
   * checksum is one damaged file: it is listed in `errors` and the rest are restored.
   */
  restore_sharepoint(
    tenant_id: string,
    site_id: string,
    options: SharePointRestoreOptions,
  ): Promise<SharePointRestoreResult>;
}
