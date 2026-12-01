import {
  GraphClientError,
  HTTPMessageHandler,
  type Context,
} from '@microsoft/microsoft-graph-client';

/**
 * A Graph request that got no HTTP answer: `fetch` rejected before any response arrived, because
 * the name did not resolve, the connection failed or reset, or TLS failed (issue #899).
 *
 * The Graph SDK wraps any other error a request throws as a `GraphError` that keeps only the native
 * error's name, `TypeError`, and drops its `cause`, so every transport failure looked alike. A
 * `GraphClientError` is the one type the SDK rethrows unchanged, so this one keeps the socket,
 * DNS or TLS error on its `cause` chain and its code on `code`, where retry classification and the
 * final report read them.
 */
export class GraphTransportError extends GraphClientError {
  /** The Node or undici code of the underlying failure, such as `ENOTFOUND`, when it has one. */
  readonly code: string | undefined;

  constructor(failure: Error) {
    super(describe_fetch_failure(failure));
    // GraphClientError resets the prototype to its own, which would break `instanceof` here.
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'GraphTransportError';
    this.code = first_code_in_chain(failure);
    this.cause = failure;
  }
}

/**
 * The SDK's transport handler, rethrowing a `fetch` rejection as `GraphTransportError` so its cause
 * survives the SDK. A rejection from an aborted signal is the signal's reason, which the retry loop
 * matches by identity to tell a timeout or cancellation apart, so it is rethrown unchanged.
 */
export class GraphTransportHandler extends HTTPMessageHandler {
  /** Sends the request, keeping the native error of a fetch that got no response. */
  override async execute(context: Context): Promise<void> {
    try {
      await super.execute(context);
    } catch (err) {
      if (err instanceof TypeError && context.options?.signal?.aborted !== true) {
        throw new GraphTransportError(err);
      }
      throw err;
    }
  }
}

/** `fetch failed: getaddrinfo ENOTFOUND graph.microsoft.com`: the rejection and its root cause. */
function describe_fetch_failure(failure: Error): string {
  const root = root_cause_of(failure);
  return root === failure || root.message === '' || root.message === failure.message
    ? failure.message
    : `${failure.message}: ${root.message}`;
}

/** The innermost Error on the `cause` chain, stopping at a cycle. */
function root_cause_of(failure: Error): Error {
  const seen = new Set<Error>([failure]);
  let root = failure;
  while (root.cause instanceof Error && !seen.has(root.cause)) {
    root = root.cause;
    seen.add(root);
  }
  return root;
}

/** The first string `code` on the error or its `cause` chain, stopping at a cycle. */
function first_code_in_chain(failure: Error): string | undefined {
  const seen = new Set<object>();
  let current: unknown = failure;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && code !== '') return code;
    current = cause;
  }
  return undefined;
}
