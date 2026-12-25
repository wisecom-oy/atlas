import { GraphError } from '@microsoft/microsoft-graph-client';

const PAYLOAD_TOO_LARGE = 413;

/**
 * Rethrows a `413` on a create as a `GraphError` that names the size of the refused request, which
 * Graph's answer leaves out (issue #1163). It keeps the status and the code, so status checks still
 * read it. Returns for every other failure.
 */
export function rethrow_if_create_too_large(err: unknown, request_body: unknown): void {
  if (!(err instanceof Error) || !('statusCode' in err)) return;
  if (err.statusCode !== PAYLOAD_TOO_LARGE) return;

  const bytes = Buffer.byteLength(JSON.stringify(request_body));
  const detail = err.message.trim() === '' ? '' : `: ${err.message.trim()}`;
  const refusal = new GraphError(
    PAYLOAD_TOO_LARGE,
    `Microsoft Graph refused the create request as too large (HTTP 413). The request was ` +
      `${(bytes / 1_000_000).toFixed(2)} MB (${bytes} bytes)${detail}`,
  );
  refusal.code = 'code' in err && typeof err.code === 'string' ? err.code : null;
  refusal.cause = err;
  throw refusal;
}
