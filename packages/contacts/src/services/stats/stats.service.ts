import {
  read_full_snapshot_stats,
  type FullSnapshotStatsSource,
} from '@wisecom/atlas-core/services/stats/full-snapshot-stats';
import { inject, injectable } from 'inversify';
import type {
  ContactsMailboxStats,
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  ContactsSnapshotSummary,
  ContactsStatsUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { aggregate_contacts_stats } from '@/services/stats/stats-aggregator';

/** Reports a mailbox's Contacts backup statistics from storage only, on a read-only context. */
@injectable()
export class ContactsStatsService implements ContactsStatsUseCase {
  private readonly _source: FullSnapshotStatsSource<
    ContactsSnapshotManifest,
    ContactsSnapshotSummary
  >;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN) manifests: ContactsManifestRepository,
  ) {
    this._source = { tenant_factory, manifests, label: 'Contacts' };
  }

  /** Reads the mailbox's summary index and newest manifest; see `read_full_snapshot_stats`. */
  async get_contacts_stats(tenant_id: string, mailbox_id: string): Promise<ContactsMailboxStats> {
    return read_full_snapshot_stats(this._source, tenant_id, mailbox_id, aggregate_contacts_stats);
  }
}
