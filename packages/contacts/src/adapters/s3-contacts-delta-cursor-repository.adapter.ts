import {
  load_full_snapshot_cursor,
  save_full_snapshot_cursor,
  type FullSnapshotCursorLayout,
} from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-cursor-store';
import type {
  ContactsDeltaCursor,
  ContactsDeltaCursorRepository,
  TenantContext,
} from '@wisecom/atlas-types';
import { injectable } from 'inversify';
import { contacts_delta_cursor_key } from '@/services/shared/storage-keys';

const LAYOUT: FullSnapshotCursorLayout = {
  label: 'contacts delta cursor',
  delta_cursor_key: contacts_delta_cursor_key,
};

/** Persists per-folder contact delta links as one encrypted JSON object per mailbox. */
@injectable()
export class S3ContactsDeltaCursorRepository implements ContactsDeltaCursorRepository {
  /** Loads the mailbox's delta cursor; undefined when none was saved, throws if unreadable or another mailbox's. */
  async load(ctx: TenantContext, mailbox_id: string): Promise<ContactsDeltaCursor | undefined> {
    return load_full_snapshot_cursor<ContactsDeltaCursor>(ctx, LAYOUT, mailbox_id);
  }

  /** Stores the mailbox's delta cursor, overwriting the previous one, and reads it back. */
  async save(ctx: TenantContext, cursor: ContactsDeltaCursor): Promise<void> {
    await save_full_snapshot_cursor(ctx, LAYOUT, cursor);
  }
}
