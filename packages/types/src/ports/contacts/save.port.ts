import type { Writable } from 'node:stream';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';

export interface ContactsSaveOptions extends OperationControlOptions {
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

export interface ContactsSaveResult {
  readonly snapshot_id: string;
  /** Contact folders the snapshot lists. Every one is described in the archive's `contacts.json`. */
  readonly folders_saved: number;
  /** Contacts written as a vCard and their stored JSON. */
  readonly contacts_saved: number;
  /** Contact photos written, each embedded in its vCard and as its own file. */
  readonly photos_saved: number;
  /**
   * Contacts left out of the archive, one line each: a missing, undecryptable, or
   * checksum-mismatched contact or photo object. `contacts.json` lists them too.
   */
  readonly errors: string[];
  /** The path the archive landed on, or an empty string when it was written to a stream. */
  readonly output_path: string;
  readonly total_bytes: number;
  readonly interrupted: boolean;
}

export interface ContactsSaveUseCase {
  /** Exports a contacts snapshot as a zip of vCards, stored JSON and photos, read from storage only. */
  save_snapshot(
    tenant_id: string,
    mailbox_id: string,
    options: ContactsSaveOptions,
  ): Promise<ContactsSaveResult>;
}
