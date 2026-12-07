import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { return_or_raise_partial } from '@wisecom/atlas-core/services/shared/unreadable-object-report';
import { inject, injectable } from 'inversify';
import type {
  CalendarCatalogUseCase,
  CalendarManifestRepository,
  CalendarSnapshotManifest,
  CalendarSnapshotSummary,
  CalendarStoredAttachment,
  CalendarStoredEvent,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  NotFoundError,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  find_event_entry,
  read_stored_attachment,
  read_stored_event,
} from '@/services/catalog/stored-event-read';

/** Lists a mailbox's calendar snapshots and reads stored events, from storage only. */
@injectable()
export class CalendarCatalogService implements CalendarCatalogUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: CalendarManifestRepository,
  ) {}

  /**
   * Lists a mailbox's calendar snapshots, newest first.
   *
   * @throws UnreadableObjectsError naming each damaged manifest, with the readable snapshots in
   *   `partial_result` (issue #631).
   */
  async list_calendar_snapshots(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarSnapshotManifest[]> {
    const mailbox = normalize_owner_id(mailbox_id);
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const listing = await this._manifests.list_readable_snapshots_by_mailbox(tenant_ctx, mailbox);
      return return_or_raise_partial(listing.unreadable_keys, listing.manifests);
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * Lists a mailbox's calendar snapshots from its summary index, newest first, decrypting only
   * manifests the index has no row for (#727).
   *
   * @throws UnreadableObjectsError naming each rowless manifest that could not be read, with the
   *   summaries in `partial_result`.
   */
  async list_calendar_snapshot_summaries(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarSnapshotSummary[]> {
    const mailbox = normalize_owner_id(mailbox_id);
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const listing = await this._manifests.list_snapshot_summaries(tenant_ctx, mailbox);
      return return_or_raise_partial(listing.unreadable_keys, listing.summaries);
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * Reads one snapshot's manifest by its key, without listing or reading the mailbox's other
   * snapshots (#1009).
   *
   * @throws NotFoundError when the mailbox has no snapshot with this ID.
   * @throws UnreadableObjectsError naming the key when the manifest is damaged.
   */
  async get_calendar_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<CalendarSnapshotManifest> {
    return this.with_snapshot(
      tenant_id,
      mailbox_id,
      snapshot_id,
      async (_ctx, manifest) => manifest,
    );
  }

  /** Reads one stored event of a snapshot. */
  async read_event(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    event_id: string,
  ): Promise<CalendarStoredEvent> {
    return this.with_snapshot(tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
      read_stored_event(ctx, manifest, find_event_entry(manifest, event_id)),
    );
  }

  /** Reads one captured file attachment of a stored event. */
  async read_event_attachment(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    event_id: string,
    attachment_id: string,
  ): Promise<CalendarStoredAttachment> {
    return this.with_snapshot(tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
      read_stored_attachment(ctx, manifest, find_event_entry(manifest, event_id), attachment_id),
    );
  }

  /** Runs a read against one snapshot's manifest, on a read-only context it closes afterwards. */
  private async with_snapshot<T>(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    read: (ctx: TenantContext, manifest: CalendarSnapshotManifest) => Promise<T>,
  ): Promise<T> {
    const mailbox = normalize_owner_id(mailbox_id);
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const manifest = await this._manifests.find_by_snapshot(tenant_ctx, mailbox, snapshot_id);
      if (manifest === undefined) {
        throw new NotFoundError(
          `Calendar snapshot ${snapshot_id} not found for mailbox ${mailbox}`,
        );
      }
      return await read(tenant_ctx, manifest);
    } finally {
      tenant_ctx.destroy();
    }
  }
}
