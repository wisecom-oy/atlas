import {
  list_full_snapshot_summaries,
  list_full_snapshots,
  read_full_snapshot,
  type FullSnapshotCatalog,
} from '@wisecom/atlas-core/services/catalog/full-snapshot-catalog';
import { inject, injectable } from 'inversify';
import type {
  ContactsCatalogUseCase,
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  ContactsSnapshotSummary,
  ContactsStoredContact,
  ContactsStoredPhoto,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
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
  private readonly _catalog: FullSnapshotCatalog<ContactsSnapshotManifest, ContactsSnapshotSummary>;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) tenant_factory: TenantContextFactory,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN) manifests: ContactsManifestRepository,
  ) {
    this._catalog = { tenant_factory, manifests, label: 'Contacts' };
  }

  /** Lists a mailbox's contacts snapshots, newest first; see `list_full_snapshots`. */
  async list_contacts_snapshots(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsSnapshotManifest[]> {
    return list_full_snapshots(this._catalog, tenant_id, mailbox_id);
  }

  /** Lists a mailbox's contacts snapshots from its summary index; see `list_full_snapshot_summaries`. */
  async list_contacts_snapshot_summaries(
    tenant_id: string,
    mailbox_id: string,
  ): Promise<ContactsSnapshotSummary[]> {
    return list_full_snapshot_summaries(this._catalog, tenant_id, mailbox_id);
  }

  /** Reads one snapshot's manifest by its key; see `read_full_snapshot`. */
  async get_contacts_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<ContactsSnapshotManifest> {
    return read_full_snapshot(
      this._catalog,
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
    return read_full_snapshot(this._catalog, tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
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
    return read_full_snapshot(this._catalog, tenant_id, mailbox_id, snapshot_id, (ctx, manifest) =>
      read_stored_photo(ctx, manifest, find_contact_entry(manifest, contact_id)),
    );
  }
}
