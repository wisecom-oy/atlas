import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { return_or_raise_partial } from '@wisecom/atlas-core/services/shared/unreadable-object-report';
import { inject, injectable } from 'inversify';
import type {
  ContactsCatalogUseCase,
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  ContactsSnapshotSummary,
  ContactsStoredContact,
  ContactsStoredPhoto,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  NotFoundError,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  find_contact_entry,
  read_stored_contact,
  read_stored_photo,
} from '@/services/catalog/stored-contact-read';

/** Lists a mailbox's contacts snapshots and reads stored contacts, from storage only. */
@injectable()
export class ContactsCatalogService implements ContactsCatalogUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: ContactsManifestRepository,
  ) {}

  /**
   * Lists a mailbox's contacts snapshots, newest first.
   *
   * @throws UnreadableObjectsError naming each damaged manifest, with the readable snapshots in
   *   `partial_result` (issue #631).
   */
  async list_contacts_snapshots(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsSnapshotManifest[]> {
    const mailbox = normalize_owner_id(mailbox_id);
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const listing = await this._manifests.list_readable_snapshots_by_mailbox(tenant_ctx, mailbox);
      return return_or_raise_partial(listing.unreadable_keys, listing.manifests);
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * Lists a mailbox's contacts snapshots from its summary index, newest first, decrypting only
   * manifests the index has no row for (#727).
   *
   * @throws UnreadableObjectsError naming each rowless manifest that could not be read, with the
   *   summaries in `partial_result`.
   */
  async list_contacts_snapshot_summaries(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsSnapshotSummary[]> {
    const mailbox = normalize_owner_id(mailbox_id);
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const listing = await this._manifests.list_snapshot_summaries(tenant_ctx, mailbox);
      return return_or_raise_partial(listing.unreadable_keys, listing.summaries);
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * Reads one snapshot's manifest by its key, without listing or reading the mailbox's other
   * snapshots (#1009).
   *
   * @throws NotFoundError when the mailbox has no snapshot with this ID.
   * @throws UnreadableObjectsError naming the key when the manifest is damaged.
   */
  async get_contacts_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<ContactsSnapshotManifest> {
    return this.with_snapshot(
      tenant_id,
      mailbox_id,
      snapshot_id,
      async (_ctx, manifest) => manifest,
    );
  }

  /** Reads one stored contact of a snapshot. */
  async read_contact(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    contact_id: string,
  ): Promise<ContactsStoredContact> {
    return this.with_snapshot(tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
      read_stored_contact(ctx, manifest, find_contact_entry(manifest, contact_id)),
    );
  }

  /** Reads the stored photo of one contact. */
  async read_contact_photo(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    contact_id: string,
  ): Promise<ContactsStoredPhoto> {
    return this.with_snapshot(tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
      read_stored_photo(ctx, manifest, find_contact_entry(manifest, contact_id)),
    );
  }

  /** Runs a read against one snapshot's manifest, on a read-only context it closes afterwards. */
  private async with_snapshot<T>(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    read: (ctx: TenantContext, manifest: ContactsSnapshotManifest) => Promise<T>,
  ): Promise<T> {
    const mailbox = normalize_owner_id(mailbox_id);
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const manifest = await this._manifests.find_by_snapshot(tenant_ctx, mailbox, snapshot_id);
      if (manifest === undefined) {
        throw new NotFoundError(
          `Contacts snapshot ${snapshot_id} not found for mailbox ${mailbox}`,
        );
      }
      return await read(tenant_ctx, manifest);
    } finally {
      tenant_ctx.destroy();
    }
  }
}
