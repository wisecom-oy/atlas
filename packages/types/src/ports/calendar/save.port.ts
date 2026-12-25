import type { Writable } from 'node:stream';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';

export interface CalendarSaveOptions extends OperationControlOptions {
  readonly snapshot_id: string;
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

export interface CalendarSaveResult {
  readonly snapshot_id: string;
  /** Calendars written as one iCalendar file each. */
  readonly calendars_saved: number;
  /** Events written to an iCalendar file and as their stored JSON. A series counts once. */
  readonly events_saved: number;
  /** Captured file attachments written as their own files. */
  readonly attachments_saved: number;
  /**
   * What the iCalendar files could not express, one line each, such as a recurrence pattern with
   * no `RRULE` equivalent. The stored JSON in the archive still holds it in full.
   */
  readonly warnings: string[];
  /**
   * Events or attachments left out of the archive, one line each: a missing, undecryptable, or
   * checksum-mismatched object. `calendar.json` lists them too.
   */
  readonly errors: string[];
  /** The path the archive landed on, or an empty string when it was written to a stream. */
  readonly output_path: string;
  readonly total_bytes: number;
  readonly interrupted: boolean;
}

export interface CalendarSaveUseCase {
  /** Exports a calendar snapshot as a zip of iCalendar files, stored JSON and attachments, read from storage only. */
  save_snapshot(
    tenant_id: string,
    mailbox_id: string,
    options: CalendarSaveOptions,
  ): Promise<CalendarSaveResult>;
}
