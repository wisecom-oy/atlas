import { full_snapshot_owner_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';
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
  ContactFolderStatus,
  ContactsConnector,
  ContactsDeltaCursorRepository,
  ContactsManifestRepository,
  ContactsStatusResult,
  ContactsStatusUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_CONNECTOR_TOKEN,
  CONTACTS_DELTA_CURSOR_REPOSITORY_TOKEN,
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { folder_label } from '@/services/shared/folder-label';

/**
 * Reports whether a mailbox's contacts backup is current by reading each folder's delta from the
 * link the next backup would resume, the same `fetch_contact_delta` call the backup makes. The link
 * Graph returns is dropped: the service never calls a repository's `save`, opens storage read-only
 * and takes no lease, so the next backup still picks up every change it counted.
 */
@injectable()
export class ContactsStatusService implements ContactsStatusUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CONTACTS_CONNECTOR_TOKEN) private readonly _connector: ContactsConnector,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: ContactsManifestRepository,
    @inject(CONTACTS_DELTA_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: ContactsDeltaCursorRepository,
  ) {}

  /**
   * Peeks at each contact folder's Graph delta to report whether a contacts backup is current,
   * without moving the sync checkpoint. Rejects with `AuthError` or `MailboxNotLicensedError` when
   * Graph refuses the peek.
   */
  async check_contacts_status(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsStatusResult> {
    const owner_id = normalize_owner_id(mailbox_id);
    const mailbox = full_snapshot_owner_ref({ tenant_id, mailbox_id: owner_id });
    const ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const cursor = await this._cursors.load(ctx, owner_id);
      // A damaged head manifest is named in the result instead of failing the mailbox (#631).
      const latest = await this._manifests.find_latest_readable(ctx, owner_id);
      // The next backup builds on nothing from before an erasure, so neither does the peek (#1154).
      const owner = { workload: 'contacts', owner_id } as const;
      const erasure = await load_owner_erasure(ctx.storage, owner);
      const resumed = state_since_erasure(erasure, latest, cursor);
      const folders = await this._connector.list_contact_folders(mailbox);
      const peeks = await peek_delta_containers({
        containers: folders.map((folder) => ({ id: folder.id, name: folder_label(folder) })),
        delta_link_by_id: resumable_container_links(
          resumed.cursor?.delta_link_by_folder,
          resumed.cursor?.snapshot_id,
          resumed.latest,
        ),
        fetch_delta: (folder_id, delta_link, limit) =>
          this._connector.fetch_contact_delta(mailbox, folder_id, delta_link, limit),
        item_label: 'contact folder',
      });
      const previous = latest.manifest;
      return {
        owner_id,
        last_backup_at: previous === undefined ? undefined : new Date(previous.created_at),
        last_snapshot_id: previous?.snapshot_id,
        total_folders: folders.length,
        folders: peeks.map(folder_row),
        ...summarize_delta_peeks(peeks),
        ...(latest.unreadable_keys.length > 0 ? { unreadable_keys: latest.unreadable_keys } : {}),
      };
    } finally {
      ctx.destroy();
    }
  }
}

/** Names a peek row with the folder fields the status result uses. */
function folder_row(peek: DeltaContainerPeek): ContactFolderStatus {
  const { id, name, ...counts } = peek;
  return { folder_id: id, folder_name: name, ...counts };
}
