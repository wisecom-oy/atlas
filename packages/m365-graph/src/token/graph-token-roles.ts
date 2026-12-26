import type { AuthenticationProvider, Client } from '@microsoft/microsoft-graph-client';

/**
 * Reads the application permissions in a Graph client's own access token (issue #1168).
 *
 * Graph answers a missing permission and the refusal of one mailbox or OneDrive with the same `403`
 * code. No request every holder of a mail permission may make exists, unlike the root site a
 * SharePoint refusal is checked against (issue #772), but Entra ID lists the granted application
 * permissions in the token's `roles` claim, which is what Graph checks a request against. The token
 * is read for this one question only and never leaves the process.
 */

const _auth_providers = new WeakMap<object, AuthenticationProvider>();

/** Remembers which provider hands out the tokens of `client`. */
export function register_token_source(client: Client, provider: AuthenticationProvider): void {
  _auth_providers.set(client, provider);
}

/**
 * True when the token of `client` holds at least one of `roles`. False when it holds none, and also
 * when that cannot be told: the client has no known provider, no token came, or the token is not
 * readable. The caller then reports a missing permission.
 */
export async function client_holds_role(
  client: object,
  roles: readonly string[],
): Promise<boolean> {
  try {
    const token = await _auth_providers.get(client)?.getAccessToken();
    const granted = token === undefined ? [] : granted_roles(token);
    return roles.some((role) => granted.includes(role));
  } catch {
    return false;
  }
}

/** The `roles` claim of a JWT, empty when it has none. Throws when the token is not a JWT. */
function granted_roles(token: string): readonly unknown[] {
  const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
  const claims = JSON.parse(payload) as { roles?: unknown } | null;
  return Array.isArray(claims?.roles) ? claims.roles : [];
}
