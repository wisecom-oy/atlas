import type { Writable } from 'node:stream';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';

export interface TeamsSaveOptions extends OperationControlOptions {
  readonly snapshot_id: string;
  /** Export only this channel. Omitted exports every channel in the snapshot. */
  readonly channel_id?: string | undefined;
  /** Output zip file path (default: auto-generated). Mutually exclusive with `output`. */
  readonly output_path?: string;
  /**
   * POSIX mode of the archive file, whatever the umask, such as `0o640` to share it with a group.
   * Default `0o600`, readable by its owner only. No effect on Windows, refused with `output`.
   */
  readonly output_mode?: number;
  /** A stream to write the archive to instead of a file. Mutually exclusive with `output_path`. */
  readonly output?: Writable;
}

export interface TeamsSaveResult {
  readonly snapshot_id: string;
  readonly channels_saved: number;
  readonly messages_saved: number;
  readonly images_inlined: number;
  /** Hosted contents written to the archive as their own files, whatever their content type. */
  readonly hosted_files: number;
  /**
   * Hosted contents the backup never captured, one line per message. The archive lacks them, so
   * the run exits 2 (see the Teams backup docs).
   */
  readonly hosted_missing: string[];
  /**
   * Channels in the archive that the snapshot index marks incomplete: the backup failed or only
   * partly captured them, so their messages may be missing or stale. The run exits 2.
   */
  readonly incomplete_channel_ids: string[];
  /** Non-fatal problems: missing, unreadable, or checksum-mismatched blobs that were skipped. */
  readonly errors: string[];
  /** The path the archive landed on, or an empty string when it was written to a stream. */
  readonly output_path: string;
  readonly total_bytes: number;
  readonly interrupted: boolean;
}

export interface TeamsSaveUseCase {
  /** Exports a Teams snapshot to a zip archive of JSON transcripts and HTML pages, read from storage only. */
  save_snapshot(
    tenant_id: string,
    team_id: string,
    options: TeamsSaveOptions,
  ): Promise<TeamsSaveResult>;
}
