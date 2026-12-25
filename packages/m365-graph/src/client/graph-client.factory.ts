import { ClientSecretCredential } from '@azure/identity';
import {
  AuthenticationHandler,
  Client,
  RedirectHandler,
  RedirectHandlerOptions,
  TelemetryHandler,
  type AuthenticationProvider,
  type Middleware,
} from '@microsoft/microsoft-graph-client';
import { TokenCredentialAuthenticationProvider } from '@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js';
import { GraphCostMiddleware } from '@/client/graph-cost-middleware';
import { TypedTokenAuthProvider } from '@/token/graph-token-auth-provider';
import { GraphTokenRejectionMiddleware } from '@/token/graph-token-rejection-middleware';
import { GraphAttemptSignalMiddleware } from '@/attempt/graph-attempt-signal-middleware';
import { GraphTransportHandler } from '@/client/graph-transport-failure';
import { register_token_source } from '@/token/graph-token-roles';
import { token_request_policies } from '@/token/graph-token-request-policies';
import type { GraphConfig } from '@wisecom/atlas-core/utils/config';

export const GRAPH_CLIENT_TOKEN = Symbol.for('GraphClient');
export const GRAPH_AUTH_PROVIDER_TOKEN = Symbol.for('GraphAuthProvider');

const GRAPH_BASE_URL = 'https://graph.microsoft.com';

/**
 * Creates an authenticated Microsoft Graph client using the OAuth2
 * client credentials flow. The SDK handles token acquisition, caching,
 * and automatic refresh.
 *
 * The middleware chain is spelled out rather than derived from `authProvider`
 * so a cost middleware can sit immediately before the HTTP handler, where it
 * observes every request actually sent, including each redirect the
 * RedirectHandler follows, since it re-executes the chain below it. It is
 * otherwise the SDK's default chain in the SDK's order, minus its RetryHandler:
 * `with_graph_retry` owns retry policy for every call.
 *
 * Hardcodes the base URL to https://graph.microsoft.com to prevent
 * any downstream override to a non-TLS endpoint. Refuses to start
 * if NODE_TLS_REJECT_UNAUTHORIZED=0 would disable certificate validation.
 */
export function create_graph_client(auth_provider: AuthenticationProvider): Client {
  assert_tls_not_disabled();
  const client = Client.initWithMiddleware({
    middleware: build_middleware_chain(auth_provider),
    baseUrl: GRAPH_BASE_URL,
  });
  register_token_source(client, auth_provider);
  return client;
}

/**
 * The SDK's default handlers with cost accounting spliced in, and the SDK's own
 * retry disabled.
 *
 * `with_graph_retry` wraps every Graph call this client serves and is strictly
 * more capable: it honours Retry-After, adds jitter, retries network faults the
 * SDK handler ignores, and reports 429s to the throttle coordinator. Leaving the SDK
 * handler retrying as well multiplied the two budgets, so one logical call could
 * reach ~52 HTTP attempts, every one of them counted against the throttling
 * limits the backoff exists to respect. Retry lives in exactly one layer now,
 * bounding a call at MAX_RETRIES + 1 attempts.
 *
 * Position still matters. The cost middleware sits below RedirectHandler, which
 * re-executes everything beneath it, so it sees each followed redirect rather
 * than one logical call. It sits above TelemetryHandler because the SDK requires
 * telemetry to be the handler immediately before the transport, so its usage
 * flags cover the real request.
 *
 * An attempt-signal middleware goes first, so a request sent inside a `with_graph_retry` attempt
 * carries the attempt's abort signal to fetch and closes with the attempt (issue #888).
 *
 * With Atlas's own provider, a token-rejection middleware sits below RedirectHandler too, so a
 * Graph `401` discards the token that hop actually carried and the retry gets a new one.
 *
 * The transport is the SDK's own, except that a fetch that got no response is rethrown with its
 * socket, DNS or TLS error kept, which the SDK would otherwise drop (issue #899).
 */
function build_middleware_chain(auth_provider: AuthenticationProvider): Middleware {
  const chain: Middleware[] = [
    new GraphAttemptSignalMiddleware(),
    new AuthenticationHandler(auth_provider),
    new RedirectHandler(new RedirectHandlerOptions()),
    ...(auth_provider instanceof TypedTokenAuthProvider
      ? [new GraphTokenRejectionMiddleware(auth_provider)]
      : []),
    new GraphCostMiddleware(),
    new TelemetryHandler(),
    new GraphTransportHandler(),
  ];

  for (let i = 0; i < chain.length - 1; i++) {
    chain[i]!.setNext?.(chain[i + 1]!);
  }
  return chain[0]!;
}

/** Fails hard if TLS cert validation has been globally disabled. */
function assert_tls_not_disabled(): void {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error(
      'NODE_TLS_REJECT_UNAUTHORIZED=0 detected — refusing to connect to Microsoft Graph ' +
        'with TLS certificate validation disabled. Remove this env var to proceed safely.',
    );
  }
}

/**
 * Creates the shared, caching authentication provider for Graph requests and validation. A failed
 * token request throws `GraphTokenRequestError` rather than the credential's own error, and a Graph
 * `401` replaces the credential so the next request carries a newly issued token.
 */
export function create_graph_auth_provider(config: GraphConfig): AuthenticationProvider {
  return new TypedTokenAuthProvider(() => create_credential_provider(config));
}

/**
 * A client-credentials provider with its own, empty MSAL token cache. Its token requests are
 * aborted once no Graph request waits for them (issues #875, #889).
 */
function create_credential_provider(config: GraphConfig): AuthenticationProvider {
  const credential = new ClientSecretCredential(
    config.tenant_id,
    config.client_id,
    config.client_secret,
    { additionalPolicies: token_request_policies() },
  );
  return new TokenCredentialAuthenticationProvider(credential, {
    scopes: ['https://graph.microsoft.com/.default'],
  });
}
