import type { SharePointSnapshotManifest } from '@/domain/sharepoint/manifest';
import type { SharePointSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type { TenantContext } from '@/ports/tenant/context.port';
import type { HeldOwnerLease } from '@/ports/lease/owner-lease.port';
import type {
  LatestReadableManifest,
  ReadableManifestListing,
  ReadableSnapshotSummaries,
} from '@/ports/storage/readable-listing.port';

/**
 * SharePoint snapshot manifests. Reads that name one snapshot, or that need every manifest to give
 * a correct answer, raise for a damaged manifest; the `readable` reads skip it and name its key
 * instead (issue #631).
 */
export interface SharePointManifestRepository {
  /**
   * Persists a snapshot manifest, then records it in the site's summary index. A backup passes
   * its lease, which is checked again right before the summary write.
   */
  save(
    ctx: TenantContext,
    manifest: SharePointSnapshotManifest,
    lease?: HeldOwnerLease,
  ): Promise<void>;

  /**
   * Replaces a snapshot's stored manifest with its folded baseline under the same snapshot id, then
   * rewrites its summary row. Only snapshot pruning calls this, under the owner's lease, which is
   * checked right before the manifest write. The write replaces the object rather than creating
   * it, unlike `save`. While the snapshot's recorded Object Lock retention lasts, the new version
   * is locked until the same instant.
   */
  replace_with_baseline(
    ctx: TenantContext,
    manifest: SharePointSnapshotManifest,
    lease: HeldOwnerLease,
  ): Promise<void>;

  /**
   * Drops the rows of several removed snapshots in one summary rewrite; logs instead of failing.
   * `lease` is checked right before the write, and a lost one is raised.
   */
  forget_snapshot_summaries(
    ctx: TenantContext,
    owner_id: string,
    snapshot_ids: readonly string[],
    lease?: HeldOwnerLease,
  ): Promise<void>;

  /**
   * Drops a removed snapshot's row from the summary index; logs instead of failing. `lease` is
   * checked right before the write, and a lost one is raised.
   */
  forget_snapshot_summary(
    ctx: TenantContext,
    site_id: string,
    snapshot_id: string,
    lease?: HeldOwnerLease,
  ): Promise<void>;

  /**
   * Finds a manifest for a site by snapshot ID.
   *
   * @throws UnreadableContentError when the snapshot's manifest is damaged.
   */
  find_by_snapshot(
    ctx: TenantContext,
    site_id: string,
    snapshot_id: string,
  ): Promise<SharePointSnapshotManifest | undefined>;

  /** Returns the newest readable manifest for a site, naming newer damaged ones. */
  find_latest_readable(
    ctx: TenantContext,
    site_id: string,
  ): Promise<LatestReadableManifest<SharePointSnapshotManifest>>;

  /**
   * Lists all snapshot manifests for a site, newest first.
   *
   * @throws UnreadableObjectsError naming every damaged manifest of the site.
   */
  list_snapshots_by_site(
    ctx: TenantContext,
    site_id: string,
  ): Promise<SharePointSnapshotManifest[]>;

  /** Lists a site's readable manifests, newest first, and the keys of the damaged ones. */
  list_readable_snapshots_by_site(
    ctx: TenantContext,
    site_id: string,
  ): Promise<ReadableManifestListing<SharePointSnapshotManifest>>;

  /** Lists a site's snapshots from its summary index, newest first, decrypting only rowless manifests. */
  list_snapshot_summaries(
    ctx: TenantContext,
    site_id: string,
  ): Promise<ReadableSnapshotSummaries<SharePointSnapshotSummary>>;

  /** Lists every site's snapshots from their summary indexes, decrypting only rowless manifests. */
  list_all_snapshot_summaries(
    ctx: TenantContext,
  ): Promise<ReadableSnapshotSummaries<SharePointSnapshotSummary>>;

  /**
   * Lists snapshot manifests for every site in the tenant.
   *
   * @throws UnreadableObjectsError naming every damaged manifest.
   */
  list_all_manifests(ctx: TenantContext): Promise<SharePointSnapshotManifest[]>;

  /**
   * Reads the manifest stored at exactly this key, as a listing would. Undefined when absent.
   *
   * @throws UnreadableContentError when it fails to decrypt, parse, or identify as its key.
   */
  read_manifest_at(
    ctx: TenantContext,
    storage_key: string,
  ): Promise<SharePointSnapshotManifest | undefined>;
}
