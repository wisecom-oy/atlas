import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { StorageUnavailableError } from '@wisecom/atlas-types';

/**
 * Passes an S3 response body on through `stream`, which fails with `StorageUnavailableError` when
 * the backend sends nothing for `idle_timeout_ms`, or breaks the connection before the last byte
 * (issue #1236). The bare `TimeoutError` or socket error is its `cause`, and the socket is
 * destroyed, never pooled.
 *
 * The clock runs only while the stream asks the socket for bytes, and starts again with every
 * chunk. A consumer that stops reading fills the buffer, which pauses the socket and stops the
 * clock, so a slow upload to Microsoft Graph is never taken for a stalled backend. An
 * `idle_timeout_ms` of 0 leaves the wait unbounded.
 *
 * A failure met before anyone reads is kept for the first read: raised at once it would have no
 * listener yet and end the process, or be missed and leave the reader waiting.
 */
export class IdleBoundedBody {
  /** The bounded body, for the SDK to read in place of the socket's own. */
  readonly stream = new Readable({
    read: (): void => this.request_bytes(),
    destroy: (err, callback): void => {
      this.stop_clock();
      this._source.destroy();
      callback(err);
    },
  });
  private _idle_timer: NodeJS.Timeout | undefined;
  private _idle_expired = false;
  private _read_started = false;
  private _early_failure: Error | undefined;

  constructor(
    private readonly _source: IncomingMessage,
    private readonly _idle_timeout_ms: number,
    private readonly _command: string,
  ) {
    // The SDK's own idle timer may be running on this socket, and it also counts a paused one.
    _source.socket.setTimeout(0);
    _source.pause();
    _source.on('data', (chunk: Buffer) => this.pass_on(chunk));
    _source.on('end', () => {
      this.stop_clock();
      this.stream.push(null);
    });
    _source.on('error', (err) => this.fail(err));
    _source.on('close', () => {
      if (!_source.readableEnded) this.fail(connection_closed());
    });
    if (_source.destroyed) this.fail(_source.errored ?? connection_closed());
  }

  private request_bytes(): void {
    this._read_started = true;
    if (this._early_failure) {
      this.stream.destroy(this._early_failure);
      return;
    }
    if (this._idle_timer === undefined) this.start_clock();
    this._source.resume();
  }

  private pass_on(chunk: Buffer): void {
    this._idle_expired = false;
    if (this.stream.push(chunk)) {
      this._idle_timer?.refresh();
      return;
    }
    this.stop_clock();
    this._source.pause();
  }

  private start_clock(): void {
    if (this._idle_timeout_ms === 0) return;
    this._idle_timer = setTimeout(() => this.confirm_stall(), this._idle_timeout_ms);
    this._idle_timer.unref();
  }

  private stop_clock(): void {
    clearTimeout(this._idle_timer);
    this._idle_timer = undefined;
    this._idle_expired = false;
  }

  /**
   * Fails the body unless a chunk was only waiting to be read. After the event loop was blocked,
   * timers run before the sockets are read, so bytes that arrived in time come right after.
   */
  private confirm_stall(): void {
    this._idle_expired = true;
    setImmediate(() => {
      if (!this._idle_expired) return;
      const message = `the response body stalled: no byte arrived for ${this._idle_timeout_ms} ms`;
      this.fail(Object.assign(new Error(message), { name: 'TimeoutError' }));
    });
  }

  private fail(cause: Error): void {
    const failure = new StorageUnavailableError(
      `S3 ${this._command} got no complete answer from the storage endpoint: ${cause.message}`,
      1,
      { cause },
    );
    if (this._read_started) this.stream.destroy(failure);
    else this._early_failure ??= failure;
  }
}

/** Stands in for the socket error when the connection ended without one, with the code of a drop. */
function connection_closed(): Error {
  return Object.assign(new Error('the connection closed'), { code: 'ECONNRESET' });
}
