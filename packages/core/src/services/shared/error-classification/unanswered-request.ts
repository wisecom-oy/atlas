/** Node socket codes for a connection that failed or broke before a complete HTTP answer arrived. */
const TRANSPORT_FAILURE_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

interface TransportErrorFields {
  readonly code?: unknown;
  readonly $metadata?: { readonly httpStatusCode?: number };
}

/** A timeout or socket failure with no HTTP status: the backend never answered the request. */
export function is_unanswered_request(err: unknown): err is Error {
  if (!(err instanceof Error) || err.name === 'AbortError') return false;
  const fields = err as TransportErrorFields;
  if (fields.$metadata?.httpStatusCode !== undefined) return false;
  if (err.name === 'TimeoutError') return true;
  return typeof fields.code === 'string' && TRANSPORT_FAILURE_CODES.has(fields.code);
}
