import { is_tls_certificate_failure } from '@wisecom/atlas-core/services/shared/error-classification/tls-certificate-failure';
import { GraphTransportError } from '@/client/graph-transport-failure';

/**
 * Recognises a transport failure: the request never got an HTTP answer, or its body stopped
 * arriving. Classification reads error codes and error names only, never the message text, which
 * carries request ids, byte ranges and item ids that can contain any word or number (issue #618).
 */

/** Node socket and DNS codes, and undici's transport codes, for failures worth repeating. */
const NETWORK_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'ENETUNREACH',
  'ENETDOWN',
  'EPIPE',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);

/**
 * Codes that mean the socket never connected: the name did not resolve, or the host refused or
 * could not be reached. A request that failed this way was never sent.
 */
const NEVER_CONNECTED_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
]);

/**
 * An aborted or timed-out transfer: a per-chunk or per-request timer firing, or the service
 * cutting the body off. A cancelled run is checked by every retry loop before it classifies, so
 * an abort that reaches this point is a transfer that can be tried again.
 */
const ABORT_ERROR_IDENTIFIERS = new Set(['AbortError', 'TimeoutError', 'ABORT_ERR']);

/**
 * The `code` the Graph SDK gives a native error it wraps: the error's `name`, with its `cause`
 * dropped. A request that got no answer reaches the retry loop as `GraphTransportError` instead,
 * so this is what is left of a body that stopped arriving after the status line, read by the SDK
 * outside the middleware chain. Fetch reports every network error as a `TypeError`, and Graph's
 * own error codes are never spelled that way.
 */
const SDK_WRAPPED_FETCH_FAILURE_CODE = 'TypeError';

/**
 * Returns true for network-level errors (socket timeout, DNS failure, connection reset, a transfer
 * aborted mid-body) that are worth retrying. Reads `code` and `name` on the error and on its
 * `cause` chain, where a raw `fetch` rejection and a `GraphTransportError` keep the socket error.
 *
 * A certificate that failed verification is not one (issue #899): it fails the same way on every
 * attempt, so the error is reported at once instead of after the whole retry budget.
 */
export function is_network_error(err: unknown): boolean {
  if (is_tls_certificate_failure(err)) return false;
  return error_and_causes(err).some(is_network_failure);
}

/**
 * Returns true when the error chain shows the socket never connected, so no byte of the request
 * reached the service. A Graph request carries the socket code on the `GraphTransportError` that
 * replaced its fetch rejection.
 */
export function is_never_connected_error(err: unknown): boolean {
  return error_and_causes(err).some(
    (link) => typeof link.code === 'string' && NEVER_CONNECTED_CODES.has(link.code),
  );
}

/** One link of the chain, judged on its own `code` and `name`. */
function is_network_failure(link: Record<string, unknown>): boolean {
  if (link instanceof GraphTransportError) return true;
  const { code, name } = link;
  if (typeof code === 'string') {
    if (NETWORK_ERROR_CODES.has(code) || ABORT_ERROR_IDENTIFIERS.has(code)) return true;
    if (code === SDK_WRAPPED_FETCH_FAILURE_CODE) return true;
  }
  return typeof name === 'string' && ABORT_ERROR_IDENTIFIERS.has(name);
}

/** The error followed by its `cause` chain, objects only, stopping at a cycle. */
function error_and_causes(err: unknown): Record<string, unknown>[] {
  const links: Record<string, unknown>[] = [];
  const seen = new Set<object>();
  let current = err;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const link = current as Record<string, unknown>;
    links.push(link);
    current = link.cause;
  }
  return links;
}
