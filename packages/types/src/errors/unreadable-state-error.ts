// A relative path on purpose, as in `index.ts`: the other packages' tests load this package from
// source, where `@/` names their own `src`, so a runtime import between files here must not use it.
import { UnreadableContentError } from '@/errors/atlas-errors';

/**
 * A stored sync-state object does not decrypt or parse, or names a different owner than its key:
 * a delta cursor, a Teams channel cursor or read checkpoint, or the identity registry.
 *
 * Sync state records where the next backup resumes. It is not backup data: every snapshot still
 * restores. That is why it has its own class, so a caller can tell it from a damaged manifest
 * (`UnreadableObjectsError`) without reading the message. The code stays
 * `ATLAS_CONTENT_UNREADABLE`, so handling by code keeps working (issue #991).
 */
export class UnreadableStateError extends UnreadableContentError {
  /** The storage key of the damaged object. */
  readonly key: string;
  /** `[key]`, in the shape `UnreadableObjectsError` names its keys. */
  readonly unreadable_keys: readonly string[];
  /**
   * True when a full backup (`--full`, `forceFull`) does not read this object and writes a new
   * one, which repairs it. False when a full backup reads it too.
   */
  readonly rebuilt_by_full_backup: boolean;

  constructor(
    message: string,
    key: string,
    options?: { cause?: unknown; rebuilt_by_full_backup?: boolean | undefined },
  ) {
    super(message, options);
    this.key = key;
    this.unreadable_keys = [key];
    this.rebuilt_by_full_backup = options?.rebuilt_by_full_backup === true;
  }
}
