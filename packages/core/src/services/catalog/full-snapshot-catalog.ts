import type {
  ReadableManifestListing,
  ReadableSnapshotSummaries,
  SnapshotSummary,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import { return_or_raise_partial } from '@/services/shared/stored-objects/unreadable-object-report';
import type { FullSnapshotManifest } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';

/** The manifest repository reads a Contacts or Calendar catalog makes; both repositories satisfy it. */
export interface FullSnapshotCatalogManifests<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
> {
  list_readable_snapshots_by_mailbox(
    ctx: TenantContext,
    mailbox_id: string,
  ): Promise<ReadableManifestListing<M>>;
  list_snapshot_summaries(
    ctx: TenantContext,
    mailbox_id: string,
  ): Promise<ReadableSnapshotSummaries<S>>;
  find_by_snapshot(
    ctx: TenantContext,
    mailbox_id: string,
    snapshot_id: string,
  ): Promise<M | undefined>;
}

/** One Contacts or Calendar workload's catalog: its tenant contexts, manifests and name. */
export interface FullSnapshotCatalog<M extends FullSnapshotManifest, S extends SnapshotSummary> {
  readonly tenant_factory: TenantContextFactory;
  readonly manifests: FullSnapshotCatalogManifests<M, S>;
  /** Workload name for the not-found message, e.g. `Calendar`. */
  readonly label: string;
}

/**
 * Runs a read on a read-only context for the mailbox, with its ID normalized, closing the context
 * afterwards.
 */
export async function with_mailbox<T>(
  tenant_factory: TenantContextFactory,
  tenant_id: string,
  mailbox_id: string,
  read: (ctx: TenantContext, mailbox: string) => Promise<T>,
): Promise<T> {
  const mailbox = normalize_owner_id(mailbox_id);
  const tenant_ctx = await tenant_factory.create_readonly(tenant_id);
  try {
    return await read(tenant_ctx, mailbox);
  } finally {
    tenant_ctx.destroy();
  }
}

/**
 * Lists a mailbox's snapshots, newest first.
 *
 * @throws UnreadableObjectsError naming each damaged manifest, with the readable snapshots in
 *   `partial_result` (issue #631).
 */
export async function list_full_snapshots<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
>(catalog: FullSnapshotCatalog<M, S>, tenant_id: string, mailbox_id: string): Promise<M[]> {
  return with_mailbox(catalog.tenant_factory, tenant_id, mailbox_id, async (ctx, mailbox) => {
    const listing = await catalog.manifests.list_readable_snapshots_by_mailbox(ctx, mailbox);
    return return_or_raise_partial(listing.unreadable_keys, listing.manifests);
  });
}

/**
 * Lists a mailbox's snapshots from its summary index, newest first, decrypting only manifests the
 * index has no row for (#727).
 *
 * @throws UnreadableObjectsError naming each rowless manifest that could not be read, with the
 *   summaries in `partial_result`.
 */
export async function list_full_snapshot_summaries<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
>(catalog: FullSnapshotCatalog<M, S>, tenant_id: string, mailbox_id: string): Promise<S[]> {
  return with_mailbox(catalog.tenant_factory, tenant_id, mailbox_id, async (ctx, mailbox) => {
    const listing = await catalog.manifests.list_snapshot_summaries(ctx, mailbox);
    return return_or_raise_partial(listing.unreadable_keys, listing.summaries);
  });
}

/**
 * Runs a read against one snapshot's manifest, found by its key without listing or reading the
 * mailbox's other snapshots (#1009), on a read-only context it closes afterwards.
 *
 * @throws NotFoundError when the mailbox has no snapshot with this ID.
 * @throws UnreadableObjectsError naming the key when the manifest is damaged.
 */
export async function read_full_snapshot<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
  T,
>(
  catalog: FullSnapshotCatalog<M, S>,
  tenant_id: string,
  mailbox_id: string,
  snapshot_id: string,
  read: (ctx: TenantContext, manifest: M) => Promise<T>,
): Promise<T> {
  return with_mailbox(catalog.tenant_factory, tenant_id, mailbox_id, async (ctx, mailbox) => {
    const manifest = await catalog.manifests.find_by_snapshot(ctx, mailbox, snapshot_id);
    if (manifest === undefined) {
      throw new NotFoundError(
        `${catalog.label} snapshot ${snapshot_id} not found for mailbox ${mailbox}`,
      );
    }
    return read(ctx, manifest);
  });
}
