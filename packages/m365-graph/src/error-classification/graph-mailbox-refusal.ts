import { GraphAccessRefusedError, MissingGraphPermissionsError } from '@wisecom/atlas-types';
import {
  is_missing_grant_refusal,
  rethrow_if_access_denied,
} from '@/error-classification/graph-permission-errors';
import { client_holds_role } from '@/token/graph-token-roles';

/** Which mailbox a call addressed, and the application permissions that each allow the call. */
export interface MailboxGrant {
  readonly mailbox_id: string;
  readonly roles: readonly string[];
}

/**
 * Rethrows the `403` of the first call into a mailbox as `GraphAccessRefusedError` when its code
 * names a missing permission the app's token does hold: Exchange then refuses this mailbox alone,
 * as an application access policy does (issue #1168). Returns for anything else, which the caller
 * reports as before. That includes a real missing permission, and a grant given through Exchange
 * RBAC for Applications, which the token does not list.
 */
export async function rethrow_if_mailbox_refused(
  client: object,
  err: unknown,
  call: MailboxGrant,
): Promise<void> {
  const denial = as_missing_grant(err);
  if (denial === undefined || !(await client_holds_role(client, call.roles))) return;
  const { status_code, graph_code } = denial;
  throw new GraphAccessRefusedError(
    `Microsoft Graph refused mailbox ${call.mailbox_id}: HTTP 403 ${graph_code}. The app holds ` +
      'the permission for this call, so Exchange refused this mailbox alone. An Exchange ' +
      'application access policy that leaves the mailbox out does this: add the mailbox to its ' +
      'scope, or leave it out of the run.',
    { owner_id: call.mailbox_id },
    'access_refused',
    { status_code, graph_code, cause: denial.cause ?? denial },
  );
}

/** The missing-grant error `err` is or stands for, or undefined for any other failure. */
function as_missing_grant(err: unknown): MissingGraphPermissionsError | undefined {
  if (err instanceof MissingGraphPermissionsError) return err;
  if (!is_missing_grant_refusal(err)) return undefined;
  try {
    rethrow_if_access_denied(err);
  } catch (typed) {
    if (typed instanceof MissingGraphPermissionsError) return typed;
  }
  return undefined;
}
