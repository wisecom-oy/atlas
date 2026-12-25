import { GraphAccessRefusedError, MissingGraphPermissionsError } from '@wisecom/atlas-types';

/** Refused items a restore records before any write was accepted, after which it ends. */
const UNPROVEN_REFUSAL_LIMIT = 20;

/**
 * Tells a missing write grant from the refusal of one item in a restore (issue #1161).
 *
 * Graph answers both with the same code. Once it accepted a write to the target, the app holds the
 * grant, so a later refusal is the item's own: the item is reported and the restore goes on. Until
 * then a refused item is recorded and the next one is tried, up to `UNPROVEN_REFUSAL_LIMIT` items,
 * so a missing grant still ends the restore instead of failing every item (issue #871).
 */
export class RestoreWriteRefusals {
  private _accepted: boolean;
  private _first: MissingGraphPermissionsError | undefined;
  private _unproven = 0;

  /** `accepted` is true when the restore already created something in the target. */
  constructor(accepted = false) {
    this._accepted = accepted;
  }

  /** Notes that Graph accepted a write to the target. */
  record_accepted_write(): void {
    this._accepted = true;
  }

  /**
   * The failure of one item: its own refusal, or the missing grant unchanged once too many items
   * were refused without an accepted write. A missing grant is run-fatal, so the caller ends there.
   */
  attribute_item(err: unknown): unknown {
    if (!(err instanceof MissingGraphPermissionsError)) return err;
    if (!this._accepted) {
      this._first ??= err;
      this._unproven += 1;
      if (this._unproven >= UNPROVEN_REFUSAL_LIMIT) return this._first;
    }
    return refused_item(err);
  }

  /**
   * The failure of a folder, calendar or contact folder. Items need it, so without an accepted
   * write its refusal stays a missing grant, which ends the restore at once.
   */
  attribute_container(err: unknown): unknown {
    return this._accepted ? refused_item(err) : err;
  }

  /** The first refusal of a restore that ended without one accepted write: a missing grant. */
  get missing_grant(): MissingGraphPermissionsError | undefined {
    return this._accepted ? undefined : this._first;
  }

  /** Throws `missing_grant` when there is one. */
  throw_missing_grant(): void {
    if (this.missing_grant !== undefined) throw this.missing_grant;
  }
}

/**
 * The refusal of one write to a target that accepted others, without the advice to grant
 * permissions the app already holds. Returns any other error unchanged. Used directly for a write
 * onto an item the restore just created, such as an attachment.
 */
export function refused_item(err: unknown): unknown {
  if (!(err instanceof MissingGraphPermissionsError)) return err;
  const { status_code, graph_code } = err;
  const code = graph_code === undefined ? '' : ` ${graph_code}`;
  return new GraphAccessRefusedError(
    `Microsoft Graph refused this write with ${status_code ?? 403}${code}`,
    {},
    'access_refused',
    { status_code, graph_code, cause: err },
  );
}
