import {
  read_full_snapshot_stats,
  type FullSnapshotStatsSource,
} from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import { inject, injectable } from 'inversify';
import type {
  CalendarMailboxStats,
  CalendarManifestRepository,
  CalendarSnapshotManifest,
  CalendarSnapshotSummary,
  CalendarStatsUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { aggregate_calendar_stats } from '@/services/stats/stats-aggregator';

/** Reports a mailbox's Calendar backup statistics from storage only, on a read-only context. */
@injectable()
export class CalendarStatsService implements CalendarStatsUseCase {
  private readonly _source: FullSnapshotStatsSource<
    CalendarSnapshotManifest,
    CalendarSnapshotSummary
  >;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN) manifests: CalendarManifestRepository,
  ) {
    this._source = { tenant_factory, manifests, label: 'Calendar' };
  }

  /** Reads the mailbox's summary index and newest manifest; see `read_full_snapshot_stats`. */
  async get_calendar_stats(tenant_id: string, mailbox_id: string): Promise<CalendarMailboxStats> {
    return read_full_snapshot_stats(this._source, tenant_id, mailbox_id, aggregate_calendar_stats);
  }
}
