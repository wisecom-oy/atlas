import type {
  LatestReadableManifest,
  ReadableSnapshotSummaries,
  SnapshotChainLink,
  SnapshotSummary,
  TenantContext,
} from '@wisecom/atlas-types';
import { read_each_readable } from '@/services/shared/stored-objects/readable-object-listing';
import { reconcile_snapshot_summaries } from '@/services/shared/snapshot-summary/snapshot-summary-reconciler';
import {
  newest_summaries_first,
  complete_summary_rows_for_read,
  type SnapshotSummaryLayout,
} from '@/services/shared/snapshot-summary/snapshot-summary-layout';
import { load_snapshot_summaries } from '@/services/shared/snapshot-summary/snapshot-summary-store';
import { find_missing_chain_links } from '@/services/shared/snapshot-manifests/snapshot-chain-check';
import { list_snapshot_owners } from '@/services/shared/snapshot-manifests/snapshot-owner-listing';
import { append_all } from '@/utils/append-all';
import { logger } from '@/utils/logger';

const OWNER_SUMMARY_READ_CONCURRENCY = 8;

/**
 * Lists one owner's snapshots from its summary index, newest first (#625).
 *
 * Costs one listing of the owner's manifest keys and one summary read, plus a decrypt for each
 * manifest the summary has no row for. Never writes: a reader may run with read-only credentials
 * or against a locked bucket, so the next backup persists any repair.
 */
export async function list_snapshot_summaries<TManifest, TSummary extends SnapshotSummary>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
  owner_id: string,
): Promise<ReadableSnapshotSummaries<TSummary>> {
  const [manifest_keys, stored] = await Promise.all([
    ctx.storage.list(layout.manifest_prefix(owner_id)),
    load_snapshot_summaries(ctx, layout, owner_id),
  ]);
  return reconcile_owner(ctx, layout, owner_id, manifest_keys, stored?.summaries ?? []);
}

/**
 * Lists every owner's snapshots, newest first. Discover owners without collecting the workload's
 * manifest keys and reconcile only a bounded group of owners at a time.
 */
export async function list_tenant_snapshot_summaries<TManifest, TSummary extends SnapshotSummary>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
): Promise<ReadableSnapshotSummaries<TSummary>> {
  const owners = await list_snapshot_owners(ctx.storage, layout.manifest_root_prefix);
  const summaries: TSummary[] = [];
  const unreadable_keys: string[] = [];
  for (let start = 0; start < owners.length; start += OWNER_SUMMARY_READ_CONCURRENCY) {
    const group = owners.slice(start, start + OWNER_SUMMARY_READ_CONCURRENCY);
    const listings = await Promise.all(
      group.map(async ({ owner_id, keys, prefix }) => {
        const [manifest_keys, stored] = await Promise.all([
          prefix ? ctx.storage.list(prefix) : [],
          load_snapshot_summaries(ctx, layout, owner_id),
        ]);
        return reconcile_owner(
          ctx,
          layout,
          owner_id,
          [...keys, ...manifest_keys],
          stored?.summaries ?? [],
        );
      }),
    );
    for (const listing of listings) {
      append_all(summaries, listing.summaries);
      append_all(unreadable_keys, listing.unreadable_keys);
    }
  }
  return { summaries: newest_summaries_first(summaries), unreadable_keys };
}

/**
 * Returns an owner's newest readable manifest, choosing it from the summary index so only that
 * manifest is decrypted. A damaged one is named and the next row tried, so damage newer than the
 * returned manifest is reported as a full scan would report it (issue #631). Snapshots that the
 * owner's newest chain builds on and that are gone are named too (issue #1217).
 */
export async function find_latest_readable_by_summary<
  TManifest extends SnapshotChainLink,
  TSummary extends SnapshotSummary,
>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
  owner_id: string,
): Promise<LatestReadableManifest<TManifest>> {
  const listing = await list_snapshot_summaries(ctx, layout, owner_id);
  const unreadable_keys = [...listing.unreadable_keys];
  for (const summary of listing.summaries) {
    const read = await read_each_readable([summary.manifest_key], (key) =>
      layout.read_manifest(ctx, key),
    );
    const manifest = read.items[0];
    if (manifest !== undefined) {
      const missing = await find_missing_chain_links(listing, (key) =>
        layout.read_manifest(ctx, key),
      );
      return {
        manifest,
        unreadable_keys,
        ...(missing.length > 0 && { missing_snapshot_ids: missing }),
      };
    }
    append_all(unreadable_keys, read.unreadable_keys);
  }
  return { manifest: undefined, unreadable_keys };
}

/** Reconciles one owner's rows with its keys and logs how many manifests had to be decrypted. */
async function reconcile_owner<TManifest, TSummary extends SnapshotSummary>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
  owner_id: string,
  manifest_keys: readonly string[],
  recorded: readonly TSummary[],
): Promise<ReadableSnapshotSummaries<TSummary>> {
  const reconciled = await reconcile_snapshot_summaries(ctx, layout, manifest_keys, recorded);
  if (reconciled.rowless_count > 0) {
    logger.debug(
      `${layout.label} snapshot summary for ${owner_id} lacked ${reconciled.rowless_count} ` +
        `of ${manifest_keys.length} manifest(s); decrypted them instead`,
    );
  }
  const summaries = await complete_summary_rows_for_read(
    ctx,
    layout,
    owner_id,
    reconciled.summaries,
  );
  return { summaries, unreadable_keys: reconciled.unreadable_keys };
}
