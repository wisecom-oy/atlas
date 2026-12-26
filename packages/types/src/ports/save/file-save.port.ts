import type { Writable } from 'node:stream';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { ChainReadOptions, ChainReadReport } from '@/ports/shared/chain-read.port';

export interface FileSaveOptions extends OperationControlOptions, ChainReadOptions {
  readonly snapshot_id: string;
  /** Only save specific files (by file ID or full path). An empty list is refused. */
  readonly file_filter?: string[];
  /** Output zip file path (default: auto-generated). Mutually exclusive with `output`. */
  readonly output_path?: string;
  /**
   * POSIX mode of the archive file, whatever the umask, such as `0o640` to share it with a group.
   * Default `0o600`, readable by its owner only. No effect on Windows, refused with `output`.
   */
  readonly output_mode?: number;
  /**
   * A stream to write the archive to instead of a file, for exports that must not touch local
   * disk (issue #44). Ended when the archive finalizes, destroyed when the run fails.
   */
  readonly output?: Writable;
  /** Skip SHA-256 integrity checks. */
  readonly skip_integrity_check?: boolean;
}

export interface FileSaveResult extends ChainReadReport {
  readonly snapshot_id: string;
  readonly files_saved: number;
  readonly files_skipped: number;
  readonly errors: string[];
  readonly integrity_failures: string[];
  /** The path the archive landed on, or an empty string when it was written to a stream. */
  readonly output_path: string;
  readonly total_bytes: number;
  readonly interrupted: boolean;
  /** Damaged manifests outside the snapshot's chain, by key: reported, not needed (issue #631). */
  readonly unreadable_keys?: string[] | undefined;
  /**
   * File filter values that matched no file while other values did. The run is partial, and the
   * CLI exits 2 (issue #707). A filter that matched no file at all rejects with NotFoundError.
   */
  readonly unmatched_file_filters?: string[] | undefined;
}

export interface OneDriveSaveUseCase {
  /** Saves files from a OneDrive snapshot to a local zip archive. */
  save_snapshot(
    tenant_id: string,
    owner_id: string,
    options: FileSaveOptions,
  ): Promise<FileSaveResult>;
}

export interface SharePointSaveUseCase {
  /** Saves files from a SharePoint snapshot to a local zip archive. */
  save_snapshot(
    tenant_id: string,
    site_id: string,
    options: FileSaveOptions,
  ): Promise<FileSaveResult>;
}
