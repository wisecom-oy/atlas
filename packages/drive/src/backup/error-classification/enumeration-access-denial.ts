import { classify_download_failure, read_graph_error_code } from '@wisecom/atlas-m365-graph';
import {
  GraphAccessRefusedError,
  MissingGraphPermissionsError,
  type RefusedGraphResource,
} from '@wisecom/atlas-types';
import type { DriveWorkload } from '@/drive-ports';
import { DRIVE_WORKLOAD_LABEL } from '@/backup/drive-workload-label';
import type { DriveGraphClient } from '@/backup/download/graph-item-content';

/**
 * Tells a missing grant from a refusal of one resource when Graph answers a drive enumeration call
 * with 403 (issue #772), and names a whole site or drive that is locked or archived (issue #1168).
 *
 * Graph answers both with the same `accessDenied` code: a SharePoint Embedded container site is
 * refused to an app holding `Sites.ReadWrite.All` with exactly the body a missing grant gets. So
 * the error alone cannot say which it is. A provider that can tell supplies `verify_read_grant`:
 * SharePoint reads the root site, which every holder of the grant may do, and OneDrive looks for the
 * permission in the app's own token. When it succeeds, Atlas reports a refusal of this resource
 * rather than a missing grant.
 */

/** How a provider tells whether the app holds the read grant, and how messages describe that. */
export interface ReadGrantCheck {
  /** Whether the app holds a grant for the provider's reads. */
  readonly holds_grant: (client: DriveGraphClient) => Promise<boolean>;
  /** What else was refused when the check failed, e.g. ` and for the tenant's root site`. */
  readonly also_refused: string;
  /** What a passed check shows, and what to do about the refused resource. */
  readonly explanation: string;
}

/** The provider values the denial classification reads. */
export interface DenialBinding {
  readonly workload: DriveWorkload;
  /** The application permissions a missing-grant error names, e.g. `['Sites.Read.All']`. */
  readonly read_permissions: readonly string[];
  /** A narrower grant that also works, named after the permissions, e.g. a `Sites.Selected` grant. */
  readonly grant_alternative?: string | undefined;
  /** Checks the read grant itself; absent when the provider has no way to. */
  readonly verify_read_grant?: ReadGrantCheck | undefined;
}

/** What a refused enumeration call addressed. */
export interface DeniedResource extends RefusedGraphResource {
  /** How messages name it, e.g. `site <id>`. */
  readonly label: string;
  /** True when the caller knows the site's web URL is a SharePoint Embedded container's. */
  readonly is_file_storage_container?: boolean | undefined;
  /** True when the call addressed one item, whose 423 says nothing about its whole site or drive. */
  readonly is_item?: boolean | undefined;
}

/**
 * How long one grant check answers for its Graph client. One client serves one tenant, so a run
 * that meets several refused sites checks once, while a long-lived SDK process still notices a
 * grant revoked or added later.
 */
const GRANT_CHECK_TTL_MS = 10 * 60_000;

interface CachedGrantCheck {
  readonly expires_at: number;
  readonly answer: Promise<boolean>;
}

/** Per client and per check: OneDrive and SharePoint share one client and ask different questions. */
const grant_checks = new WeakMap<DriveGraphClient, Map<ReadGrantCheck, CachedGrantCheck>>();

/**
 * Rethrows a Graph 403 from an enumeration call, or a 423 for a whole site or drive, as a typed
 * error, and returns for anything else.
 */
export async function rethrow_enumeration_denial(
  binding: DenialBinding,
  client: DriveGraphClient,
  err: unknown,
  resource: DeniedResource,
): Promise<void> {
  const status = graph_status_of(err);
  if (status === 423 && resource.is_item !== true) throw locked_error(binding, err, resource);
  if (status !== 403) return;
  if (classify_download_failure(err) !== 'missing_permission') {
    throw access_refused_error(binding, err, resource, 'code');
  }
  if (binding.verify_read_grant === undefined) {
    throw missing_permissions_error(binding, err, `for ${resource.label}`);
  }
  if (await check_read_grant_once(binding.verify_read_grant, client)) {
    throw access_refused_error(binding, err, resource, 'grant');
  }
  throw missing_permissions_error(
    binding,
    err,
    `for ${resource.label}${binding.verify_read_grant.also_refused}`,
  );
}

/**
 * The missing-grant error for a 403 whose code means a missing grant. Names the HTTP status, the
 * Graph code, what was refused, and the permissions to grant.
 */
export function missing_permissions_error(
  binding: DenialBinding,
  err: unknown,
  refused: string,
): MissingGraphPermissionsError {
  const graph_code = read_graph_error_code(err);
  const label = DRIVE_WORKLOAD_LABEL[binding.workload];
  const alternative =
    binding.grant_alternative === undefined ? '' : `, or ${binding.grant_alternative}`;
  return new MissingGraphPermissionsError(
    `Microsoft Graph returned HTTP 403 ${graph_code} ${refused}. The app registration needs the ` +
      `${label} application permissions ${binding.read_permissions.join(', ')} with admin ` +
      `consent${alternative}.`,
    { permissions: binding.read_permissions, status_code: 403, graph_code, cause: err },
  );
}

/** Runs the grant check, reusing a definite answer for its client until it expires. */
async function check_read_grant_once(
  check: ReadGrantCheck,
  client: DriveGraphClient,
): Promise<boolean> {
  const answers = grant_checks.get(client) ?? new Map<ReadGrantCheck, CachedGrantCheck>();
  grant_checks.set(client, answers);
  const cached = answers.get(check);
  if (cached !== undefined && cached.expires_at > Date.now()) return await cached.answer;
  const answer = check.holds_grant(client);
  answers.set(check, { expires_at: Date.now() + GRANT_CHECK_TTL_MS, answer });
  try {
    return await answer;
  } catch (check_err) {
    // A check that failed says nothing about the grant, so the next refusal asks again.
    answers.delete(check);
    throw check_err;
  }
}

/** The 423 of a whole site or drive, which an administrator locked or archived. */
function locked_error(
  binding: DenialBinding,
  err: unknown,
  resource: DeniedResource,
): GraphAccessRefusedError {
  const graph_code = read_graph_error_code(err);
  return new GraphAccessRefusedError(
    `Microsoft Graph refused ${DRIVE_WORKLOAD_LABEL[binding.workload]} ${resource.label}: ` +
      `HTTP 423 ${graph_code}. It is locked or archived. Unlock or reactivate it in the ` +
      'SharePoint admin center, or leave it out of the run. Its earlier backups stay readable.',
    { site_id: resource.site_id, drive_id: resource.drive_id, owner_id: resource.owner_id },
    'locked_or_archived',
    { status_code: 423, graph_code, cause: err },
  );
}

/** The refusal of one resource, worded for why Atlas did not report it as a missing grant. */
function access_refused_error(
  binding: DenialBinding,
  err: unknown,
  resource: DeniedResource,
  known_by: 'code' | 'grant',
): GraphAccessRefusedError {
  const graph_code = read_graph_error_code(err);
  const label = DRIVE_WORKLOAD_LABEL[binding.workload];
  const container = resource.is_file_storage_container === true;
  return new GraphAccessRefusedError(
    `Microsoft Graph refused ${label} ${resource.label}: HTTP 403 ${graph_code}. ` +
      refusal_explanation(binding, known_by, container),
    { site_id: resource.site_id, drive_id: resource.drive_id, owner_id: resource.owner_id },
    container ? 'file_storage_container' : 'access_refused',
    { status_code: 403, graph_code, cause: err },
  );
}

/** Why Atlas reports a refusal rather than a missing grant, and what to do about it. */
function refusal_explanation(
  binding: DenialBinding,
  known_by: 'code' | 'grant',
  container: boolean,
): string {
  if (container) {
    return (
      'Its URL is under /contentstorage/: it is a SharePoint Embedded container, which needs ' +
      'FileStorageContainer.Selected. Atlas does not back these up; leave it out of the run.'
    );
  }
  const explanation = known_by === 'grant' ? binding.verify_read_grant?.explanation : undefined;
  if (explanation !== undefined) return explanation;
  return 'The code does not name a missing permission. Retrying returns the same answer.';
}

/** The HTTP status a Graph error carries, or undefined. */
function graph_status_of(err: unknown): unknown {
  return err !== null && typeof err === 'object' && 'statusCode' in err
    ? err.statusCode
    : undefined;
}
