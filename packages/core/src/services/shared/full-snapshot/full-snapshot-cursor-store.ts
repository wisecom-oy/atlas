import type { TenantContext } from '@wisecom/atlas-types';
import {
  load_encrypted_json_bound_to_key,
  state_names_key_check,
} from '@/services/shared/stored-objects/encrypted-state-reader';
import { write_encrypted_json } from '@/services/shared/stored-objects/stored-json-writer';
import { UNLOCKED_STATE_WRITE } from '@/services/shared/object-lock/run-object-lock';

/** Where one mailbox workload with full snapshots keeps a mailbox's delta cursor. */
export interface FullSnapshotCursorLayout {
  /** Operator-facing name, e.g. `calendar delta cursor`. */
  readonly label: string;
  readonly delta_cursor_key: (mailbox_id: string) => string;
}

/** A full backup does not read the cursor and writes a new one, so `--full` repairs it (#991). */
const FULL_BACKUP_REBUILDS = { rebuilt_by_full_backup: true } as const;

/**
 * Loads a mailbox's delta cursor; undefined when none was saved. Raises when it is unreadable or
 * names another mailbox.
 */
export async function load_full_snapshot_cursor<C extends { readonly mailbox_id: string }>(
  ctx: TenantContext,
  layout: FullSnapshotCursorLayout,
  mailbox_id: string,
): Promise<C | undefined> {
  return load_encrypted_json_bound_to_key<C>(
    ctx,
    layout.delta_cursor_key(mailbox_id),
    (cursor) => layout.delta_cursor_key(cursor.mailbox_id),
    FULL_BACKUP_REBUILDS,
  );
}

/** Stores a mailbox's delta cursor, overwriting the previous one, and reads it back. */
export async function save_full_snapshot_cursor<C extends { readonly mailbox_id: string }>(
  ctx: TenantContext,
  layout: FullSnapshotCursorLayout,
  cursor: C,
): Promise<void> {
  const key_cursor_names = (body: C): string => layout.delta_cursor_key(body.mailbox_id);
  await write_encrypted_json(
    ctx,
    {
      key: layout.delta_cursor_key(cursor.mailbox_id),
      label: layout.label,
      reader_check: state_names_key_check(key_cursor_names, FULL_BACKUP_REBUILDS),
      write: 'overwrite',
      confirm_read_back: true,
      object_lock_policy: UNLOCKED_STATE_WRITE,
    },
    cursor,
  );
}
