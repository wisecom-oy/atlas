import {
  SHAREPOINT_CONNECTOR_TOKEN,
  type OneDriveRestoreOptions,
  type SharePointRestoreOptions,
  type SharePointSiteConnector,
} from '@wisecom/atlas-types';
import {
  resolve_target_owner_id,
  rethrow_target_not_found,
} from '@/restore-target/restore-target-lookup';
import type { RestoreSide } from '@/restore-target/target-tenant';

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
  const target_owner_id = await resolve_target_owner_id(
    side.target_identity,
    tenant_id,
    target,
    'owner',
  );
  return { ...options, target_owner_id };
}

/**
 * Resolves `targetSiteId` where the restore writes, the way `atlas sharepoint restore --target-site`
 * does. The target is a live site, so every form (URL, `hostname:/sites/<name>`, or site ID) is
 * looked up through the target container's connector, which in a cross-tenant restore is the
 * destination tenant's. The connector returns the hostname-free site ID the service compares
 * against the source.
 */
export async function resolve_sharepoint_restore_target(
  side: RestoreSide,
  tenant_id: string,
  options: SharePointRestoreOptions,
): Promise<SharePointRestoreOptions> {
  const target = options.target_site_id;
  if (!needs_lookup(target, options)) return options;
  const connector = side.container.get<SharePointSiteConnector>(SHAREPOINT_CONNECTOR_TOKEN);
  const site = await rethrow_target_not_found(target, 'site', () =>
    connector.resolve_site({ tenant_id, site_url_or_id: target }),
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
