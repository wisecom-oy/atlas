import { backup_full_snapshot } from '@wisecom/atlas-core/services/backup/full-snapshot-backup';
import type { FullSnapshotPorts } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-ports';
import { inject, injectable } from 'inversify';
import type {
  CalendarBackupOptions,
  CalendarBackupResult,
  CalendarBackupUseCase,
  CalendarConnector,
  CalendarDeltaCursorRepository,
  CalendarManifestRepository,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_CONNECTOR_TOKEN,
  CALENDAR_DELTA_CURSOR_REPOSITORY_TOKEN,
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';

import { calendar_backup_target, type CalendarBackupTarget } from '@/services/backup/backup-target';

/**
 * Backs up one mailbox's calendars as a full snapshot manifest. Each calendar keeps its own delta
 * link; a run that changes nothing writes no snapshot but still advances the cursor. Read-only
 * calendars (Birthdays, read-only shares) are skipped, since restore could not write them back,
 * unless the previous snapshot holds them.
 */
@injectable()
export class CalendarBackupService implements CalendarBackupUseCase {
  private readonly _ports: FullSnapshotPorts;
  private readonly _target: CalendarBackupTarget;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CALENDAR_CONNECTOR_TOKEN) connector: CalendarConnector,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN) manifests: CalendarManifestRepository,
    @inject(CALENDAR_DELTA_CURSOR_REPOSITORY_TOKEN) cursors: CalendarDeltaCursorRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {
    this._ports = { tenant_factory, leases: this._leases };
    this._target = calendar_backup_target(connector, manifests, cursors);
  }

  /**
   * Backs up the mailbox's calendars; returns the new snapshot, or none when nothing changed. The
   * run holds the mailbox's calendar lease from before it reads the cursor until it ends.
   *
   * @throws OwnerBusyError when another operation holds the mailbox's calendar backup.
   * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
   *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
   */
  async backup_calendar(
    tenant_id: string,
    mailbox_id: string,
    options: CalendarBackupOptions = {},
  ): Promise<CalendarBackupResult> {
    return backup_full_snapshot(this._ports, this._target, tenant_id, mailbox_id, options);
  }
}
