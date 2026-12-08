import type { Client } from '@microsoft/microsoft-graph-client';
import {
  cancellable_sleep,
  describe_graph_error,
  get_graph_binary_with_idle_timeout,
  is_permanent_item_error,
  read_graph_error_code,
  rethrow_if_access_denied,
  rethrow_if_mailbox_not_licensed,
  with_graph_retry,
} from '@wisecom/atlas-m365-graph';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { get_active_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { MimeUnavailableError } from '@wisecom/atlas-types';

/**
 * Per-attempt timeout. A MIME body carries its attachments inline and runs to Graph's message
 * ceiling, which the default 60 s window kills on slow links (issue #33). A body that stops
 * arriving is cut off sooner, by the download's 60 s idle timeout (issue #883).
 */
const MIME_DOWNLOAD_TIMEOUT_MS = 1_800_000;
/** Requests per message when `$value` keeps answering 2xx with no body (issue #848). */
const EMPTY_BODY_ATTEMPTS = 3;
/** Wait before asking again for a body that came back empty, multiplied by the attempt number. */
const EMPTY_BODY_RETRY_DELAY_MS = 2_000;

/**
 * Fetches a message's original RFC 5322 MIME via `/$value`: the bytes that
 * transited SMTP, with the Received chain, DKIM/SPF results, threading headers,
 * and any S/MIME payload intact (issue #50). Attachments are embedded, so a
 * MIME capture needs no separate attachment requests.
 *
 * Rejects with `MimeUnavailableError` when Exchange refuses the conversion for good with a 5xx,
 * such as `500 ErrorMimeContentConversionFailed`, so the caller can record why (issue #812).
 * Rejects with the Graph error for any other refusal, a `4xx` included: a `400`, `401` or `404`
 * on a message the delta page just listed does not prove the message has no MIME, so the caller
 * records it as a failure for now and the next run asks again (issue #849). Rejects when every
 * attempt answered with an empty body, which is never an RFC 5322 message (issue #848).
 */
export async function fetch_message_mime(
  client: Client,
  owner_id: string,
  message_id: string,
  immutable_id_prefer: string,
): Promise<Buffer> {
  const url = `/users/${owner_id}/messages/${message_id}/$value`;
  try {
    return await download_non_empty_mime(client, url, immutable_id_prefer, message_id);
  } catch (err) {
    rethrow_if_mailbox_not_licensed(err);
    rethrow_if_access_denied(err);
    if (is_permanent_item_error(err)) {
      throw new MimeUnavailableError(describe_graph_error(err), read_graph_error_code(err), {
        cause: err,
      });
    }
    throw err;
  }
}

/**
 * Downloads `/$value`, asking again when Graph answers 2xx with an empty body. A transient fault
 * answers that way, and storing the zero bytes would pass as a captured message (issue #848).
 * Rejects once all attempts came back empty. A body shorter than its `Content-Length` never gets
 * here: fetch rejects it as a terminated transfer, which `with_graph_retry` retries.
 */
async function download_non_empty_mime(
  client: Client,
  url: string,
  immutable_id_prefer: string,
  message_id: string,
): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    const mime = await download_mime_once(client, url, immutable_id_prefer);
    if (mime.length > 0) return mime;
    if (attempt === EMPTY_BODY_ATTEMPTS) {
      throw new Error(`Graph returned an empty MIME body on ${EMPTY_BODY_ATTEMPTS} attempts`);
    }
    logger.debug(`empty MIME body for message ${message_id}, attempt ${attempt}; asking again`);
    await cancellable_sleep(EMPTY_BODY_RETRY_DELAY_MS * attempt, get_active_abort_signal());
  }
}

/**
 * One `/$value` download under the Graph retry policy for transient statuses and transport, with
 * the body read inside each attempt under its idle timeout.
 */
async function download_mime_once(
  client: Client,
  url: string,
  immutable_id_prefer: string,
): Promise<Buffer> {
  const { bytes } = await with_graph_retry(
    (attempt_signal) =>
      get_graph_binary_with_idle_timeout(
        client.api(url).header('Prefer', immutable_id_prefer),
        attempt_signal,
      ),
    { timeout_ms: MIME_DOWNLOAD_TIMEOUT_MS },
  );
  return bytes;
}
