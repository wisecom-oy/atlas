import type { MailMessage } from '@wisecom/atlas-types';
import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { capture_message, type MessageCapture } from '@/services/backup/folder-message-processor';
import type { MessageCaptureScope } from '@/services/backup/mailbox-sync-run';

/**
 * Messages of one mailbox captured at once (issue #796). Exchange Online allows an app four
 * concurrent requests per mailbox, so a fifth would only queue behind the mailbox's rate limiter,
 * which enforces that limit across every kind of request.
 */
export const MESSAGE_CAPTURE_CONCURRENCY = 4;

export interface PageCaptureHooks {
  readonly is_interrupted: () => boolean;
  /** Called as each message is stored, in finish order, for progress reporting. */
  readonly on_captured: (message: MailMessage) => void;
}

export interface PageCapture {
  /** The captured messages in page order: every message when not interrupted, else the first ones. */
  readonly captures: MessageCapture[];
  /** True when an interrupt left messages of the page unstarted. */
  readonly interrupted: boolean;
}

/** One page's shared worker state: the next message to take, and how the page has gone so far. */
interface CapturePool {
  readonly captures: MessageCapture[];
  next: number;
  interrupted: boolean;
  failure: Error | undefined;
}

/**
 * Captures a page's messages with up to `MESSAGE_CAPTURE_CONCURRENCY` in flight.
 *
 * Workers take messages in page order and stop taking them on an interrupt; what is in flight
 * finishes, so the captures returned are always the page's first messages with none missing between
 * them. A failure that is not one message's own, such as lost access, a Graph outage, a
 * cancellation or a storage error, also stops the workers: the page waits for what is in flight to
 * settle and then rejects with it, so no capture is still running when the folder fails.
 */
export async function capture_page_messages(
  scope: MessageCaptureScope,
  messages: readonly MailMessage[],
  hooks: PageCaptureHooks,
): Promise<PageCapture> {
  const pool: CapturePool = { captures: [], next: 0, interrupted: false, failure: undefined };
  const worker_count = Math.min(MESSAGE_CAPTURE_CONCURRENCY, messages.length);
  await Promise.all(
    Array.from({ length: worker_count }, () => run_capture_worker(scope, messages, hooks, pool)),
  );
  if (pool.failure !== undefined) throw pool.failure;
  return { captures: pool.captures, interrupted: pool.interrupted };
}

/** Takes messages off the page one at a time until none is left or the page has to stop. */
async function run_capture_worker(
  scope: MessageCaptureScope,
  messages: readonly MailMessage[],
  hooks: PageCaptureHooks,
  pool: CapturePool,
): Promise<void> {
  while (pool.next < messages.length && pool.failure === undefined && !pool.interrupted) {
    if (hooks.is_interrupted()) {
      pool.interrupted = true;
      return;
    }
    const index = pool.next++;
    const message = messages[index]!;
    try {
      pool.captures[index] = await capture_message(scope, message);
      hooks.on_captured(message);
    } catch (err) {
      pool.failure = first_failure_unless_storage_full(pool.failure, err);
    }
  }
}

/**
 * Keeps the first failure of the page, except that a full storage replaces any other: it ends the
 * whole run rather than one folder, so it must not be hidden behind a failure that landed first.
 */
function first_failure_unless_storage_full(recorded: Error | undefined, err: unknown): Error {
  const failure = err instanceof Error ? err : new Error(String(err));
  return recorded === undefined || find_storage_full_error(failure) !== undefined
    ? failure
    : recorded;
}
