import type {
  AttachmentEntry,
  MailboxPurpose,
  Manifest,
  ManifestEntry,
} from '@/domain/outlook/manifest';
import type { OutlookSnapshotSummary } from '@/domain/shared/snapshot-summary';

export interface MailboxSummary {
  readonly owner_id: string;
  /** Mailbox address from the newest manifest that recorded one; display metadata only. */
  readonly owner_email?: string;
  /** Purpose from the newest manifest that recorded one; 'shared' = shared mailbox. Absent when never recorded. */
  readonly mailbox_purpose?: MailboxPurpose;
  readonly snapshot_count: number;
  /** Messages in the latest snapshot's merged chain, after recorded removals. */
  readonly total_objects: number;
  readonly total_size_bytes: number;
  readonly last_backup_at: Date;
}

/** A snapshot as `outlook list -m` reports it: its summary row and what its chain holds. */
export interface OutlookSnapshotListing extends OutlookSnapshotSummary {
  /**
   * Messages in the snapshot's merged chain, after recorded removals: the set `verify`, `restore -s`
   * and `save -s` read (issue #711). Unlike `total_objects`, it falls when deletions are recorded.
   */
  readonly object_count: number;
}

/**
 * A decrypted stored message. MIME entries (`payload_format: 'mime'`) expose the
 * RFC 5322 bytes in `raw` and carry no `message` object and no separate
 * attachments — their attachments are embedded in the MIME. Legacy Graph JSON
 * entries expose the parsed payload in `message` plus manifest attachments.
 */
export interface ReadMessageResult {
  /** Decrypted blob exactly as stored; always present. */
  readonly raw: Buffer;
  /** Parsed Graph JSON payload; absent for MIME entries. */
  readonly message?: Record<string, unknown>;
  readonly attachments: AttachmentEntry[];
  /** 'mime' = `raw` is RFC 5322 MIME. Absent = legacy Graph JSON payload. */
  readonly payload_format?: 'mime' | undefined;
}

export interface CatalogUseCase {
  list_mailboxes(tenant_id: string): Promise<MailboxSummary[]>;
  list_snapshots(tenant_id: string, owner_id: string): Promise<Manifest[]>;
  /** Lists a mailbox's snapshots from its summary index, newest first, without their entries. */
  list_snapshot_summaries(tenant_id: string, owner_id: string): Promise<OutlookSnapshotListing[]>;
  /**
   * Yields the messages a snapshot holds, `page_size` at a time: the newest entry of each, merged
   * from the snapshot and every older one, as restore and save select them.
   */
  list_snapshot_items(
    tenant_id: string,
    snapshot_id: string,
    page_size: number,
  ): AsyncGenerator<ManifestEntry[]>;
  get_snapshot_detail(tenant_id: string, snapshot_id: string): Promise<Manifest | undefined>;
  read_message(
    tenant_id: string,
    snapshot_id: string,
    message_ref: string,
  ): Promise<ReadMessageResult | undefined>;
}
