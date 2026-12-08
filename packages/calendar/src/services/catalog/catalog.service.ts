import {
  list_full_snapshot_summaries,
  list_full_snapshots,
  read_full_snapshot,
  type FullSnapshotCatalog,
} from '@wisecom/atlas-core/services/catalog/full-snapshot-catalog';
import { inject, injectable } from 'inversify';
import type {
  CalendarCatalogUseCase,
  CalendarManifestRepository,
  CalendarSnapshotManifest,
  CalendarSnapshotSummary,
  CalendarStoredAttachment,
  CalendarStoredEvent,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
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
  private readonly _catalog: FullSnapshotCatalog<CalendarSnapshotManifest, CalendarSnapshotSummary>;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN) manifests: CalendarManifestRepository,
  ) {
    this._catalog = { tenant_factory, manifests, label: 'Calendar' };
  }

  /** Lists a mailbox's calendar snapshots, newest first; see `list_full_snapshots`. */
  async list_calendar_snapshots(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarSnapshotManifest[]> {
    return list_full_snapshots(this._catalog, tenant_id, mailbox_id);
  }

  /** Lists a mailbox's calendar snapshots from its summary index; see `list_full_snapshot_summaries`. */
  async list_calendar_snapshot_summaries(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarSnapshotSummary[]> {
    return list_full_snapshot_summaries(this._catalog, tenant_id, mailbox_id);
  }

  /** Reads one snapshot's manifest by its key; see `read_full_snapshot`. */
  async get_calendar_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<CalendarSnapshotManifest> {
    return read_full_snapshot(
      this._catalog,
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
    return read_full_snapshot(this._catalog, tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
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
    return read_full_snapshot(this._catalog, tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
      read_stored_attachment(ctx, manifest, find_event_entry(manifest, event_id), attachment_id),
    );
  }
}
