import { backup_full_snapshot } from '@wisecom/atlas-core/services/backup/full-snapshot-backup';
import type { FullSnapshotBackupPorts } from '@wisecom/atlas-core/services/backup/full-snapshot-backup-target';
import { inject, injectable } from 'inversify';
import type {
  ContactsBackupOptions,
  ContactsBackupResult,
  ContactsBackupUseCase,
  ContactsConnector,
  ContactsDeltaCursorRepository,
  ContactsManifestRepository,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_CONNECTOR_TOKEN,
  CONTACTS_DELTA_CURSOR_REPOSITORY_TOKEN,
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';

import { contacts_backup_target, type ContactsBackupTarget } from '@/services/backup/backup-target';

/**
 * Backs up one mailbox's contacts as a full snapshot manifest. Each folder keeps its own
 * delta link; a run that changes nothing writes no snapshot but still advances the cursor.
 */
@injectable()
export class ContactsBackupService implements ContactsBackupUseCase {
  private readonly _ports: FullSnapshotBackupPorts;
  private readonly _target: ContactsBackupTarget;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CONTACTS_CONNECTOR_TOKEN) connector: ContactsConnector,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN) manifests: ContactsManifestRepository,
    @inject(CONTACTS_DELTA_CURSOR_REPOSITORY_TOKEN) cursors: ContactsDeltaCursorRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {
    this._ports = { tenant_factory, leases: this._leases };
    this._target = contacts_backup_target(connector, manifests, cursors);
  }

  /**
   * Backs up the mailbox's contacts; returns the new snapshot, or none when nothing changed. The
   * run holds the mailbox's contacts lease from before it reads the cursor until it ends.
   *
   * @throws OwnerBusyError when another operation holds the mailbox's contacts backup.
   * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
   *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
   */
  async backup_contacts(
    tenant_id: string,
    mailbox_id: string,
    options: ContactsBackupOptions = {},
  ): Promise<ContactsBackupResult> {
    return backup_full_snapshot(this._ports, this._target, tenant_id, mailbox_id, options);
  }
}
