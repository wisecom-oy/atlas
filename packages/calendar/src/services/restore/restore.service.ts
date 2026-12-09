import { restore_full_snapshot } from '@wisecom/atlas-core/services/restore/full-snapshot-restore';
import type { FullSnapshotRestoreOutcome } from '@wisecom/atlas-core/services/restore/full-snapshot-restore-target';
import type { FullSnapshotPorts } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-ports';
import { inject, injectable } from 'inversify';
import type {
  CalendarConnector,
  CalendarManifestRepository,
  CalendarRestoreOptions,
  CalendarRestoreResult,
  CalendarRestoreUseCase,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_CONNECTOR_TOKEN,
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';

import {
  calendar_restore_target,
  type CalendarRestoreTarget,
} from '@/services/restore/restore-target';

/** The shared restore outcome in the calendar result's names. */
function to_restore_result(
  snapshot_id: string,
  outcome: FullSnapshotRestoreOutcome,
): CalendarRestoreResult {
  return {
    snapshot_id,
    events_restored: outcome.restored,
    events_skipped: outcome.skipped,
    calendars_created: outcome.containers_created,
    errors: outcome.errors,
    interrupted: outcome.interrupted,
    ...(outcome.unmatched_ids.length > 0 ? { unmatched_event_ids: outcome.unmatched_ids } : {}),
  };
}

/**
 * Restores a calendar snapshot into the source mailbox or a target mailbox. Existing events are
 * never overwritten or duplicated, and restored events carry no attendees, so no one is invited.
 */
@injectable()
export class CalendarRestoreService implements CalendarRestoreUseCase {
  private readonly _ports: FullSnapshotPorts;
  private readonly _target: CalendarRestoreTarget;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CALENDAR_CONNECTOR_TOKEN) connector: CalendarConnector,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN) manifests: CalendarManifestRepository,
    @inject(OWNER_LEASE_TOKEN) leases: OwnerLeasePort,
  ) {
    this._ports = { tenant_factory, leases };
    this._target = calendar_restore_target(connector, manifests);
  }

  /** Restores a snapshot into the source or a target mailbox without re-inviting attendees. */
  async restore_calendar(
    tenant_id: string,
    mailbox_id: string,
    options: CalendarRestoreOptions,
  ): Promise<CalendarRestoreResult> {
    const outcome = await restore_full_snapshot(this._ports, this._target, {
      tenant_id,
      mailbox_id,
      options,
      entry_ids: options.event_ids,
    });
    return to_restore_result(options.snapshot_id, outcome);
  }
}
