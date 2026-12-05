import type {
  MailboxConnector,
  MailMessage,
  ManifestEntry,
  ObjectLockPolicy,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  capture_mime_payload,
  store_single_message,
} from '@/services/backup/message-payload-store';

/** Where a folder's messages are read from and stored to. */
export interface MessageCaptureScope {
  readonly ctx: TenantContext;
  readonly connector: MailboxConnector;
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly object_lock_policy?: ObjectLockPolicy;
}

/** What capturing one message produced, for its page to record once the page is captured. */
export interface MessageCapture {
  readonly manifest_entry: ManifestEntry;
  readonly was_new: boolean;
  /** The JSON payload stands in for the MIME, so the message's attachments are fetched apart. */
  readonly attachments_pending: boolean;
  /** Why the MIME capture failed for now; the folder's delta link is withheld (issue #614). */
  readonly error?: string;
  /** Why Exchange refused the MIME for good; reported, and the folder still completes (#812). */
  readonly loss?: string;
}

/**
 * Captures a single message: capture MIME, dedup check, encrypt, store.
 * MIME embeds its attachments, so only a JSON fallback leaves attachments to fetch. Reactions and
 * pin are read for the whole page apart from this and added to the entry afterwards (issue #513).
 * A MIME capture that failed for now is returned as `error` (issue #614); one Exchange refused for
 * good is recorded on the entry and returned as `loss` (issue #812). Nothing shared is changed, so
 * a page's messages can be captured concurrently.
 */
export async function capture_message(
  scope: MessageCaptureScope,
  message: MailMessage,
): Promise<MessageCapture> {
  const { ctx, connector, tenant_id, owner_id, object_lock_policy } = scope;
  const { mime, failure, unavailable } = await capture_mime_payload(
    connector,
    tenant_id,
    owner_id,
    message,
  );
  const stored = await store_single_message(ctx, message, owner_id, object_lock_policy, mime);
  return {
    manifest_entry:
      unavailable === undefined
        ? stored.manifest_entry
        : { ...stored.manifest_entry, mime_unavailable: unavailable },
    was_new: stored.was_new,
    attachments_pending: !mime && message.has_attachments,
    ...(failure === undefined
      ? {}
      : {
          error: `message ${message.message_id}: original MIME not captured, stored from the JSON payload (${failure})`,
        }),
    ...(unavailable === undefined
      ? {}
      : {
          loss: `message ${message.message_id}: original MIME not captured, Exchange cannot convert it (${unavailable}); stored from the JSON payload and not retried until the message changes`,
        }),
  };
}
