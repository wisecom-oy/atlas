import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError } from '@wisecom/atlas-types';
import { handle_fatal_error } from '@/fatal-error';

/**
 * Issue #899: a Graph request that got no response now keeps its socket, DNS or TLS error. An
 * exhausted transport failure prints the connection hint, and a certificate that failed
 * verification is a failure for a person rather than the transient exit 3.
 */

const CONNECTION_HINT = 'Cannot reach the remote service';
const CERTIFICATE_HINT = 'TLS certificate of the remote service did not verify';

let previous_exit_code: typeof process.exitCode;
let diagnostics: string[];

beforeEach(() => {
  previous_exit_code = process.exitCode;
  process.exitCode = undefined;
  diagnostics = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    diagnostics.push(args.join(' '));
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  process.exitCode = previous_exit_code;
  vi.restoreAllMocks();
});

/** The shape of the `GraphTransportError` Atlas's Graph client throws for a rejected fetch. */
function graph_transport_error(code: string | undefined, message: string): Error {
  const socket = Object.assign(new Error(message), { code });
  return Object.assign(new Error(`fetch failed: ${message}`), {
    name: 'GraphTransportError',
    code,
    cause: new TypeError('fetch failed', { cause: socket }),
  });
}

/** An exhausted Graph call whose last attempt got no response. */
function exhausted(cause: Error): GraphUnavailableError {
  return new GraphUnavailableError(
    'Microsoft Graph was unavailable after 12 retries over 1410 s: no HTTP response',
    { retries: 12, elapsed_ms: 1_410_000 },
    { cause },
  );
}

describe('fatal Graph transport failures', () => {
  it('exits 3 with the connection hint and the code for an exhausted DNS failure', () => {
    handle_fatal_error(exhausted(graph_transport_error('ENOTFOUND', 'getaddrinfo ENOTFOUND')));

    const output = diagnostics.join('\n');
    expect(process.exitCode).toBe(3);
    expect(output).toContain('Atlas code: ATLAS_GRAPH_UNAVAILABLE');
    expect(output).toContain('Transport code: ENOTFOUND');
    expect(output).toContain(CONNECTION_HINT);
  });

  it('prints the connection hint for a code the CLI does not list', () => {
    handle_fatal_error(exhausted(graph_transport_error(undefined, 'unknown transport failure')));

    expect(process.exitCode).toBe(3);
    expect(diagnostics.join('\n')).toContain(CONNECTION_HINT);
  });

  it('prints no connection hint for an exhausted Graph call that did get a response', () => {
    handle_fatal_error(
      new GraphUnavailableError(
        'Microsoft Graph was unavailable after 12 retries over 1410 s: HTTP 503',
        { retries: 12, elapsed_ms: 1_410_000 },
        { status_code: 503 },
      ),
    );

    expect(process.exitCode).toBe(3);
    expect(diagnostics.join('\n')).not.toContain(CONNECTION_HINT);
  });

  it.each(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED'])(
    'exits 1 with the certificate hint for %s',
    (code) => {
      handle_fatal_error(graph_transport_error(code, 'certificate did not verify'));

      const output = diagnostics.join('\n');
      expect(process.exitCode).toBe(1);
      expect(output).toContain(`Transport code: ${code}`);
      expect(output).toContain(CERTIFICATE_HINT);
      expect(output).not.toContain(CONNECTION_HINT);
    },
  );
});
