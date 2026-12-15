import type { DrivePermission, DrivePermissionGrantee } from '@wisecom/atlas-types';

/** A grantee as an operator reads it: name and address when known, else the id. */
export function describe_grantee(grantee: DrivePermissionGrantee | undefined): string {
  if (!grantee) return 'unknown grantee';
  const label = grantee.display_name ?? grantee.login_name ?? grantee.id ?? grantee.type;
  return grantee.email ? `${label} <${grantee.email}>` : label;
}

/** One line naming a permission, such as `link edit/organization` or `grant write to Jane Roe`. */
export function describe_permission(permission: DrivePermission): string {
  const roles = permission.roles.join('+');
  if (permission.link) return `link ${permission.link.type}/${permission.link.scope} (${roles})`;
  return `grant ${roles} to ${describe_grantee(permission.granted_to)}`;
}

/** Graph `link.scope` of the "people with existing access" link SharePoint adds to new items. */
const EXISTING_ACCESS_SCOPE = 'existingAccess';

/**
 * Whether a restore reapplies this permission. Two kinds are not, and both stay in the backup so
 * "who had access" is complete and are left out of the applied and skipped counts:
 *
 * - `owner` grants: `invite` cannot grant the owner role, and the restore target's owner already
 *   holds it.
 * - `existingAccess` links: they grant nothing beyond the access people already hold, Graph adds
 *   one to every new item, and `createLink` refuses the scope (`500 generalException` for the
 *   stored `unknown` type, `400 invalidRequest` for any other), so a 500 would be retried for the
 *   whole retry budget (issue #1147).
 */
export function is_reapplicable_permission(permission: DrivePermission): boolean {
  if (permission.link?.scope === EXISTING_ACCESS_SCOPE) return false;
  return !permission.roles.includes('owner');
}
