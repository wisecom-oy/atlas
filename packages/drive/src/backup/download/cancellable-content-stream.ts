import { Readable, addAbortSignal } from 'node:stream';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';

/**
 * Presents a Graph content body as buffers, closing it as soon as `abort_signal` fires, also while
 * a read is pending or before the first one (issue #1135). The read then rejects with an
 * `AbortError` whose `cause` is the signal's reason. The signal's listener goes with the stream.
 *
 * A web body goes through `Readable.fromWeb`, whose `destroy()` cancels the body's reader.
 * `Readable.from` iterates it instead, and a web iterator queues its `return()` behind the pending
 * read, so a stalled body stayed open.
 */
export function as_cancellable_buffers(
  stream: NodeJS.ReadableStream,
  abort_signal: AbortSignal | undefined,
): AsyncIterable<Buffer> {
  const readable =
    stream instanceof Readable ? stream : Readable.fromWeb(stream as unknown as NodeWebStream);
  // The reader gets the failure from its own read. Without a listener, a body that fails or is
  // cancelled before the first read would raise an uncaught `error` event and end the process.
  readable.on('error', () => undefined);
  if (abort_signal === undefined) return readable;
  return addAbortSignal(abort_signal, readable);
}
