/** A 200 whose body never ends, and whether its reader gave it up. */
export interface StalledBinaryResponse {
  readonly response: Response;
  /** True once the body was cancelled, which is what releases the socket of a real one. */
  readonly cancelled: () => boolean;
}

/** Builds a 200 that serves its headers and `first_chunk`, then stalls without closing. */
export function stalled_binary_response(first_chunk: Uint8Array): StalledBinaryResponse {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller): void {
      controller.enqueue(first_chunk);
    },
    cancel(): void {
      cancelled = true;
    },
  });
  const headers = { 'Content-Type': 'application/octet-stream' };
  return { response: new Response(body, { status: 200, headers }), cancelled: () => cancelled };
}
