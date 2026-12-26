import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import {
  type DeltaContainerPeek,
  peek_delta_containers,
  summarize_delta_peeks,
} from '@wisecom/atlas-core/services/shared/status-peek/full-snapshot-status-peek';
import { resumable_container_links } from '@wisecom/atlas-core/services/shared/snapshot-manifests/delta-cursor-binding';
import {
  load_owner_erasure,
  state_since_erasure,
} from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';
import { inject, injectable } from 'inversify';
import type {
  CalendarConnector,
  CalendarDeltaCursorRepository,
  CalendarManifestRepository,
  CalendarStatus,
  CalendarStatusResult,
  CalendarStatusUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_CONNECTOR_TOKEN,
  CALENDAR_DELTA_CURSOR_REPOSITORY_TOKEN,
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  contain_read_only_refusal,
  is_backed_up_calendar,
} from '@/services/shared/backed-up-calendar';
import { full_snapshot_owner_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';

/**
 * Reports whether a mailbox's calendar backup is current by reading each calendar's delta from the
 * link the next backup would resume, the same `fetch_event_delta` call the backup makes. The link
 * Graph returns is dropped: the service never calls a repository's `save`, opens storage read-only
 * and takes no lease, so the next backup still picks up every change it counted.
 */
@injectable()
export class CalendarStatusService implements CalendarStatusUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CALENDAR_CONNECTOR_TOKEN) private readonly _connector: CalendarConnector,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: CalendarManifestRepository,
    @inject(CALENDAR_DELTA_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: CalendarDeltaCursorRepository,
  ) {}

  /**
   * Peeks at each calendar's Graph delta to report whether a calendar backup is current, without
   * moving the sync checkpoint. Rejects with `AuthError` or `MailboxNotLicensedError` when Graph
   * refuses the peek.
   */
  async check_calendar_status(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<CalendarStatusResult> {
    const owner_id = normalize_owner_id(mailbox_id);
    const mailbox = full_snapshot_owner_ref({ tenant_id, mailbox_id: owner_id });
    const ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const cursor = await this._cursors.load(ctx, owner_id);
      // A damaged head manifest is named in the result instead of failing the mailbox (#631).
      const latest = await this._manifests.find_latest_readable(ctx, owner_id);
      // The next backup builds on nothing from before an erasure, so neither does the peek (#1154).
      const owner = { workload: 'calendar', owner_id } as const;
      const erasure = await load_owner_erasure(ctx.storage, owner);
      const resumed = state_since_erasure(erasure, latest, cursor);
      const listed = await this._connector.list_calendars(mailbox);
      const recorded = resumed.latest.manifest?.calendars ?? [];
      const recorded_ids = new Set(recorded.map((c) => c.calendar_id));
      const calendars = listed.filter((c) => is_backed_up_calendar(c, recorded_ids.has(c.id)));
      const by_id = new Map(calendars.map((calendar) => [calendar.id, calendar]));
      const peeks = await peek_delta_containers({
        containers: calendars.map((calendar) => ({ id: calendar.id, name: calendar.display_name })),
        delta_link_by_id: resumable_container_links(
          resumed.cursor?.delta_link_by_calendar,
          resumed.cursor?.snapshot_id,
          resumed.latest,
        ),
        fetch_delta: (calendar_id, delta_link, limit) =>
          contain_read_only_refusal(by_id.get(calendar_id), () =>
            this._connector.fetch_event_delta(mailbox, calendar_id, delta_link, limit),
          ),
        item_label: 'calendar',
      });
      const previous = latest.manifest;
      return {
        owner_id,
        last_backup_at: previous === undefined ? undefined : new Date(previous.created_at),
        last_snapshot_id: previous?.snapshot_id,
        total_calendars: calendars.length,
        calendars: peeks.map(calendar_row),
        ...summarize_delta_peeks(peeks),
        ...(latest.unreadable_keys.length > 0 ? { unreadable_keys: latest.unreadable_keys } : {}),
      };
    } finally {
      ctx.destroy();
    }
  }
}

/** Names a peek row with the calendar fields the status result uses. */
function calendar_row(peek: DeltaContainerPeek): CalendarStatus {
  const { id, name, ...counts } = peek;
  return { calendar_id: id, calendar_name: name, ...counts };
}
