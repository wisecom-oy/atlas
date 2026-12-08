/**
 * Issue #899: the Graph SDK wrapped every rejected `fetch` as `statusCode: -1`, `code: 'TypeError'`
 * with no `cause`, so a DNS failure, a reset and a TLS certificate failure looked alike. All were
 * retried for the whole budget and reported as `TypeError: fetch failed`. A real Graph client runs
 * here over a fetch that rejects the way undici does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, type AuthenticationProvider } from '@microsoft/microsoft-graph-client';
import { GraphUnavailableError } from '@wisecom/atlas-types';
import { create_graph_client } from '@/client/graph-client.factory';
import { with_graph_retry } from '@/retry/graph-request-error-handler';
import {
  is_network_error,
  is_never_connected_error,
} from '@/error-classification/graph-network-error';
import { GraphTransportError, GraphTransportHandler } from '@/client/graph-transport-failure';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const STATIC_TOKEN: AuthenticationProvider = { getAccessToken: () => Promise.resolve('token') };
const FOLDERS_PATH = '/users/user-1/mailFolders';
/** `with_graph_retry` sends the first attempt and 12 retries. */
const MAX_ATTEMPTS = 13;

/** What undici rejects with when no response arrived: `fetch failed`, the socket error as cause. */
function fetch_failure(code: string, message: string): TypeError {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) });
}

/** Stubs fetch to reject with `failures` in turn, then answer an empty folder listing. */
function stub_fetch(...failures: unknown[]): ReturnType<typeof vi.fn> {
  const fetch = vi.fn((): Promise<Response> => {
    const failure = failures.shift();
    if (failure !== undefined) return Promise.reject(failure);
    const body = JSON.stringify({ value: [] });
    return Promise.resolve(
      new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** Reads the folder listing through Atlas's Graph client, inside the retry loop. */
function list_folders(): Promise<unknown> {
  const client = create_graph_client(STATIC_TOKEN);
  return with_graph_retry(() => client.api(FOLDERS_PATH).get() as Promise<unknown>).catch(
    (e: unknown) => e,
  );
}

/** Lets every retry of the loop run, and returns what the call settled with. */
async function settle(promise: Promise<unknown>): Promise<unknown> {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    await vi.advanceTimersByTimeAsync(300_000);
  }
  return await promise;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('GraphTransportHandler', () => {
  it('keeps the socket error of a fetch that got no response', async () => {
    const native = fetch_failure('ENOTFOUND', 'getaddrinfo ENOTFOUND graph.microsoft.com');
    stub_fetch(native);
    const client = Client.initWithMiddleware({ middleware: new GraphTransportHandler() });

    const err = await client
      .api(FOLDERS_PATH)
      .get()
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(GraphTransportError);
    expect(err).toMatchObject({ code: 'ENOTFOUND', cause: native });
    expect((err as Error).message).toBe('fetch failed: getaddrinfo ENOTFOUND graph.microsoft.com');
    expect(is_network_error(err)).toBe(true);
    expect(is_never_connected_error(err)).toBe(true);
  });

  it('rethrows the abort reason of a cancelled request unchanged', async () => {
    const reason = new Error('Run interrupted by Ctrl+C');
    const controller = new AbortController();
    controller.abort(reason);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(reason));
    const client = Client.initWithMiddleware({ middleware: new GraphTransportHandler() });

    const err = await client
      .api(FOLDERS_PATH)
      .option('signal', controller.signal)
      .get()
      .catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(GraphTransportError);
    expect((err as Error).message).toBe(reason.message);
  });
});

describe('Graph requests that got no response, through the retry loop', () => {
  it.each([
    ['ECONNRESET', 'read ECONNRESET'],
    ['ETIMEDOUT', 'connect ETIMEDOUT'],
    ['EAI_AGAIN', 'getaddrinfo EAI_AGAIN graph.microsoft.com'],
    ['UND_ERR_SOCKET', 'other side closed'],
    ['UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error'],
  ])('retries %s', async (code, message) => {
    const fetch = stub_fetch(fetch_failure(code, message));

    expect(await settle(list_folders())).toEqual({ value: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'unable to verify the first certificate'],
    ['CERT_HAS_EXPIRED', 'certificate has expired'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'self-signed certificate in certificate chain'],
  ])('reports %s at once rather than retrying it', async (code, message) => {
    const fetch = stub_fetch(
      ...Array.from({ length: MAX_ATTEMPTS }, () => fetch_failure(code, message)),
    );

    const failure = await settle(list_folders());

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(failure).toBeInstanceOf(GraphTransportError);
    expect(failure).not.toBeInstanceOf(GraphUnavailableError);
    expect(failure).toMatchObject({ code });
  });

  it('names the transport failure once the budget is spent', async () => {
    const message = 'getaddrinfo ENOTFOUND graph.microsoft.com';
    stub_fetch(...Array.from({ length: MAX_ATTEMPTS }, () => fetch_failure('ENOTFOUND', message)));

    const failure = await settle(list_folders());

    expect(failure).toBeInstanceOf(GraphUnavailableError);
    expect(failure).toMatchObject({ status_code: undefined, graph_code: undefined, retries: 12 });
    expect((failure as Error).cause).toBeInstanceOf(GraphTransportError);
    expect((failure as Error).message).toContain(
      `no HTTP response (ENOTFOUND: fetch failed: ${message})`,
    );
  });

  it('still retries a fetch failure that carries no code', async () => {
    const fetch = stub_fetch(new TypeError('fetch failed'));

    expect(await settle(list_folders())).toEqual({ value: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
