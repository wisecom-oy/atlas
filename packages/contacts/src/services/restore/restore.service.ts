import { restore_full_snapshot } from '@wisecom/atlas-core/services/restore/full-snapshot-restore';
import type { FullSnapshotRestoreOutcome } from '@wisecom/atlas-core/services/restore/full-snapshot-restore-target';
import type { FullSnapshotPorts } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-ports';
import { inject, injectable } from 'inversify';
import type {
  ContactsConnector,
  ContactsManifestRepository,
  ContactsRestoreOptions,
  ContactsRestoreResult,
  ContactsRestoreUseCase,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_CONNECTOR_TOKEN,
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';

import {
  contacts_restore_target,
  type ContactsRestoreTarget,
} from '@/services/restore/restore-target';

/** The shared restore outcome in the contacts result's names. */
function to_restore_result(
  snapshot_id: string,
  outcome: FullSnapshotRestoreOutcome,
): ContactsRestoreResult {
  return {
    snapshot_id,
    contacts_restored: outcome.restored,
    contacts_skipped: outcome.skipped,
    folders_created: outcome.containers_created,
    errors: outcome.errors,
    interrupted: outcome.interrupted,
    ...(outcome.unmatched_ids.length > 0 ? { unmatched_contact_ids: outcome.unmatched_ids } : {}),
  };
}

/**
 * Restores a contacts snapshot into the source mailbox or a target mailbox. Existing contacts
 * are never overwritten: an entry the target folder already holds, as the original contact or as
 * an earlier restore's tagged copy, is skipped.
 */
@injectable()
export class ContactsRestoreService implements ContactsRestoreUseCase {
  private readonly _ports: FullSnapshotPorts;
  private readonly _target: ContactsRestoreTarget;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CONTACTS_CONNECTOR_TOKEN) connector: ContactsConnector,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN) manifests: ContactsManifestRepository,
    @inject(OWNER_LEASE_TOKEN) leases: OwnerLeasePort,
  ) {
    this._ports = { tenant_factory, leases };
    this._target = contacts_restore_target(connector, manifests);
  }

  /** Restores a snapshot into the source or a target mailbox without overwriting existing contacts. */
  async restore_contacts(
    tenant_id: string,
    mailbox_id: string,
    options: ContactsRestoreOptions,
  ): Promise<ContactsRestoreResult> {
    const outcome = await restore_full_snapshot(this._ports, this._target, {
      tenant_id,
      mailbox_id,
      options,
      entry_ids: options.contact_ids,
    });
    return to_restore_result(options.snapshot_id, outcome);
  }
}
