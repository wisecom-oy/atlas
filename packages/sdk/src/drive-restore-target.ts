import {
  NotFoundError,
  SHAREPOINT_CONNECTOR_TOKEN,
  type OneDriveRestoreOptions,
  type SharePointRestoreOptions,
  type SharePointSiteConnector,
} from '@wisecom/atlas-types';
import { canonical_site_id } from '@wisecom/atlas-types/domain/sharepoint/site-id';
import { resolve_owner_object_id } from '@/owner-resolution';
import type { RestoreSide } from '@/target-tenant';

/**
 * Resolves `targetOwnerId` where the restore writes, the way `atlas onedrive restore --target-owner`
 * does: an email is looked up, an object ID passes through without a Graph call.
 */
export async function resolve_onedrive_restore_target(
  side: RestoreSide,
  tenant_id: string,
  options: OneDriveRestoreOptions,
): Promise<OneDriveRestoreOptions> {
  const target = options.target_owner_id;
  if (!needs_lookup(target, options)) return options;
  const target_owner_id = await rethrow_target_not_found(target, 'owner', () =>
    resolve_owner_object_id(side.target_identity, tenant_id, target),
  );
  return { ...options, target_owner_id };
}

/**
 * Resolves `targetSiteId` where the restore writes, the way `atlas sharepoint restore --target-site`
 * does. A composite site ID is reduced to its hostname-free form without a Graph call, as the
 * source site is; a URL or `hostname:/sites/<name>` reference is resolved through the target
 * container's connector, so a cross-tenant restore looks the site up in the destination tenant.
 */
export async function resolve_sharepoint_restore_target(
  side: RestoreSide,
  tenant_id: string,
  options: SharePointRestoreOptions,
): Promise<SharePointRestoreOptions> {
  const target = options.target_site_id;
  if (!needs_lookup(target, options)) return options;
  if (target.includes(',')) return { ...options, target_site_id: canonical_site_id(target) };
  const connector = side.container.get<SharePointSiteConnector>(SHAREPOINT_CONNECTOR_TOKEN);
  const site = await rethrow_target_not_found(target, 'site', () =>
    connector.resolve_site(tenant_id, target),
  );
  return { ...options, target_site_id: site.site_id };
}

/**
 * A target to look up: set, and the restore not already cancelled. A cancelled restore returns its
 * interrupted result without touching Graph, so the lookup would be the only request it sends.
 */
function needs_lookup(
  target: string | undefined,
  options: { readonly should_interrupt?: () => boolean },
): target is string {
  return target !== undefined && target !== '' && options.should_interrupt?.() !== true;
}

/**
 * Runs a target lookup, reporting a Graph `404` as a `NotFoundError` that names the target. Any
 * other failure, such as a `403` or an outage, is passed on unchanged: it says Graph could not
 * answer, not that the target is absent.
 */
async function rethrow_target_not_found<T>(
  target: string,
  kind: 'owner' | 'site',
  lookup: () => Promise<T>,
): Promise<T> {
  try {
    return await lookup();
  } catch (err) {
    if (graph_status_of(err) !== 404) throw err;
    throw new NotFoundError(
      `Restore target ${kind} "${target}" was not found in Microsoft Graph.`,
      {
        cause: err,
      },
    );
  }
}

/** The HTTP status a Graph error carries on `statusCode`, or undefined for any other failure. */
function graph_status_of(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null || !('statusCode' in err)) return undefined;
  return typeof err.statusCode === 'number' ? err.statusCode : undefined;
}
