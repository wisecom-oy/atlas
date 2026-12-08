import { inject, injectable } from 'inversify';
import type {
  CalendarManifestRepository,
  OwnerLeasePort,
  QuarantineResult,
  QuarantineUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  quarantine_unreadable_object,
  type QuarantineTarget,
} from '@wisecom/atlas-core/services/quarantine/stored-object-quarantine';
import { full_snapshot_quarantine_target } from '@wisecom/atlas-core/services/quarantine/full-snapshot-quarantine-target';
import { calendar_delta_cursor_key, calendar_manifest_key } from '@/services/shared/storage-keys';

/** Moves an unreadable calendar manifest aside (issue #631). */
@injectable()
export class CalendarQuarantineService implements QuarantineUseCase {
  private readonly _target: QuarantineTarget;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN) manifests: CalendarManifestRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {
    this._target = full_snapshot_quarantine_target(
      {
        workload: 'calendar',
        label: 'Calendar',
        manifest_key: calendar_manifest_key,
        delta_cursor_key: calendar_delta_cursor_key,
      },
      manifests,
    );
  }

  /**
   * Moves the manifest at `storage_key` to `_quarantine/`, refusing one that reads cleanly, then
   * removes the mailbox's delta cursor and the moved manifest's summary row. See
   * `full_snapshot_quarantine_target`.
   */
  async quarantine_unreadable_object(
    tenant_id: string,
    storage_key: string,
  ): Promise<QuarantineResult> {
    return quarantine_unreadable_object(
      this._tenant_factory,
      this._leases,
      this._target,
      tenant_id,
      storage_key,
    );
  }
}
