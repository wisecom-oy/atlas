import {
  delete_full_snapshot,
  delete_full_snapshot_mailbox,
  type FullSnapshotDeletionLayout,
} from '@wisecom/atlas-core/services/deletion/shared/full-snapshot-deletion';
import type { LeasedDeletionPorts } from '@wisecom/atlas-core/services/deletion/shared/leased-owner-deletion';
import { inject, injectable } from 'inversify';
import type {
  CalendarDeletionUseCase,
  DeletionResult,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { OWNER_LEASE_TOKEN, TENANT_CONTEXT_FACTORY_TOKEN } from '@wisecom/atlas-types';
import {
  calendar_delta_cursor_key,
  calendar_manifest_key,
  calendar_mailbox_prefixes,
} from '@/services/shared/storage-keys';

const LAYOUT: FullSnapshotDeletionLayout = {
  workload: 'calendar',
  label: 'Calendar',
  mailbox_prefixes: calendar_mailbox_prefixes,
  manifest_key: calendar_manifest_key,
  delta_cursor_key: calendar_delta_cursor_key,
};

/**
 * Deletes a mailbox's calendar data or single snapshots, using a storage-only tenant context. Each
 * deletion holds the mailbox's calendar lease, so it is refused with `OwnerBusyError` while a backup
 * of the mailbox runs (issue #623).
 */
@injectable()
export class CalendarDeletionService implements CalendarDeletionUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  private get _ports(): LeasedDeletionPorts {
    return { tenant_factory: this._tenant_factory, leases: this._leases };
  }

  /** Deletes all backed-up calendar data for a mailbox. */
  async delete_mailbox_data(tenant_id: string, mailbox_id: string): Promise<DeletionResult> {
    return delete_full_snapshot_mailbox(this._ports, LAYOUT, tenant_id, mailbox_id);
  }

  /** Deletes one snapshot manifest and the mailbox's delta cursor; see `delete_full_snapshot`. */
  async delete_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<DeletionResult> {
    return delete_full_snapshot(this._ports, LAYOUT, tenant_id, mailbox_id, snapshot_id);
  }
}
