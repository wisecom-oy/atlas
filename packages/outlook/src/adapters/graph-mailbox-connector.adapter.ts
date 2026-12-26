import { inject, injectable } from 'inversify';
import type { Client } from '@microsoft/microsoft-graph-client';
import type {
  MailboxConnector,
  MailboxPurpose,
  MailboxRef,
  MailFolder,
  MailFolderListOptions,
  MailMessage,
  MessageAttachment,
  DeltaSyncResult,
  DeltaPageCallback,
  MessageExtendedProperties,
} from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  map_attachments,
  needs_content_download,
  resolve_downloaded_attachment,
} from '@/adapters/graph-attachment-mapper';
import {
  describe_graph_error,
  GRAPH_CLIENT_TOKEN,
  is_invalid_delta_error,
  read_user_exists,
  rethrow_if_access_denied,
  rethrow_if_mailbox_refused,
  rethrow_if_mailbox_not_licensed,
  probe_graph_read,
  rethrow_if_retry_exhausted,
  with_graph_retry,
} from '@wisecom/atlas-m365-graph';
import { fetch_message_mime } from '@/adapters/graph-message-mime-fetcher';
import { fetch_message_extended_properties } from '@/adapters/graph-message-extended-property-fetcher';
import { fetch_attachment_content } from '@/adapters/graph-attachment-content-fetcher';
import {
  extract_user_ids,
  parse_mailbox_settings_purpose,
  type GraphUserRecord,
  type GraphFolderRecord,
  type GraphAttachmentRecord,
} from '@/adapters/graph-mailbox-response-mappers';
import { create_folder_reader, list_mail_folder_tree } from '@/adapters/graph-mail-folder-listing';
import type { GraphDeltaMessage } from '@/adapters/graph-delta-message-mapper';
import { graph_message_to_mail_message } from '@/adapters/graph-delta-message-mapper';
import { IMMUTABLE_ID_PREFER, run_mail_delta_pass } from '@/adapters/graph-mail-delta-sync';
import { create_delta_handover } from '@/adapters/graph-delta-round-events';
import { collect_all_pages, collect_counted_listing } from '@/adapters/graph-collection-paging';

@injectable()
export class GraphMailboxConnector implements MailboxConnector {
  constructor(@inject(GRAPH_CLIENT_TOKEN) private readonly _client: Client) {}

  /**
   * Lists all user mailbox IDs in the tenant by paging through the /users endpoint.
   * Only returns users that have a mail address set.
   */
  async list_mailboxes(_tenant_id: string): Promise<string[]> {
    try {
      const url = '/users?$select=id,mail,displayName&$filter=mail ne null&$top=999';
      const user_records = await collect_all_pages<GraphUserRecord>(this._client, url);
      return extract_user_ids(user_records);
    } catch (err) {
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /**
   * Checks whether a mailbox exists in the tenant via GET /users/{id}. A 404 is read again before
   * it is believed, since Graph answers one for a user whose directory replica lags (issue #862).
   */
  async mailbox_exists(mailbox: MailboxRef): Promise<boolean> {
    try {
      return await read_user_exists(this._client, mailbox.mailbox_id);
    } catch (err) {
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /** Reads the Inbox folder's id, which needs the same permission as every message read. */
  async probe_availability(mailbox: MailboxRef): Promise<void> {
    await probe_graph_read(
      this._client,
      `/users/${mailbox.mailbox_id}/mailFolders/inbox?$select=id`,
    );
  }

  /**
   * Resolves userPurpose from mailboxSettings; undefined when the lookup fails, since metadata must
   * never fail a backup. An exhausted retry budget is rethrown: the folder listing that follows
   * would otherwise spend a second budget on the same outage (issue #773).
   */
  async get_mailbox_purpose(mailbox: MailboxRef): Promise<MailboxPurpose | undefined> {
    try {
      return parse_mailbox_settings_purpose(
        await with_graph_retry(() =>
          this._client
            .api(`/users/${mailbox.mailbox_id}/mailboxSettings?$select=userPurpose`)
            .get(),
        ),
      );
    } catch (err) {
      rethrow_if_retry_exhausted(err);
      // 403/404 on some shared/resource mailboxes is a known Graph quirk.
      logger.debug(
        `mailboxSettings lookup failed for ${mailbox.mailbox_id}: ${describe_graph_error(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Lists every mail folder in the mailbox, at any nesting depth.
   *
   * @throws ListingIncompleteError when one folder level holds fewer folders than Graph counted.
   * @throws GraphAccessRefusedError when Exchange refuses this mailbox to an app that may read mail.
   */
  async list_mail_folders(
    mailbox: MailboxRef,
    options?: MailFolderListOptions,
  ): Promise<MailFolder[]> {
    try {
      return await list_mail_folder_tree(
        (url) => collect_counted_listing<GraphFolderRecord>(this._client, url, 'mail folders'),
        mailbox.mailbox_id,
        options,
        create_folder_reader(
          // Folder reads resolve ids compared against the listing, so they need the same format.
          (url) =>
            with_graph_retry(() =>
              this._client.api(url).header('Prefer', IMMUTABLE_ID_PREFER).get(),
            ),
          mailbox.mailbox_id,
        ),
      );
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      await rethrow_if_mailbox_refused(this._client, err, {
        mailbox_id: mailbox.mailbox_id,
        roles: ['Mail.Read', 'Mail.ReadWrite'],
      });
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /**
   * Fetches messages changed since the previous delta link for one folder.
   * If prev_delta_link is provided, resumes from that point.
   * Falls back to full enumeration when Graph reports an invalid delta state, even mid-paging:
   * messages already handed to on_page are handed over again only when they changed since, and
   * removals already read are kept (issue #642).
   */
  async fetch_delta(
    mailbox: MailboxRef,
    folder_id: string,
    prev_delta_link?: string,
    on_page?: DeltaPageCallback,
    page_size?: number,
  ): Promise<DeltaSyncResult> {
    logger.debug(
      prev_delta_link
        ? `fetch_delta: resuming from saved delta link`
        : `fetch_delta: starting initial full sync`,
    );
    const pass = { owner_id: mailbox.mailbox_id, folder_id, page_size: page_size ?? 10, on_page };
    const handover = create_delta_handover();

    try {
      return await run_mail_delta_pass(
        this._client,
        { ...pass, prev_delta_link, delta_reset: false },
        handover,
      );
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      if (is_invalid_delta_error(err)) {
        logger.debug(
          `fetch_delta: invalid delta token, falling back to full sync ` +
            `(${handover.handed_over.size} message(s) already handed over)`,
        );
        return await run_mail_delta_pass(
          this._client,
          { ...pass, prev_delta_link: undefined, delta_reset: true },
          handover,
        );
      }
      throw err;
    }
  }

  /** Fetches a single message by ID, returning its full JSON body as a Buffer. */
  async fetch_message(mailbox: MailboxRef, message_id: string): Promise<MailMessage> {
    try {
      const response = await with_graph_retry(
        () =>
          this._client
            .api(`/users/${mailbox.mailbox_id}/messages/${message_id}`)
            .header('Prefer', IMMUTABLE_ID_PREFER)
            .get() as Promise<GraphDeltaMessage>,
      );

      return graph_message_to_mail_message(response);
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /** Fetches the message's original RFC 5322 MIME (issue #50). */
  async fetch_mime(mailbox: MailboxRef, message_id: string): Promise<Buffer> {
    return fetch_message_mime(this._client, mailbox.mailbox_id, message_id, IMMUTABLE_ID_PREFER);
  }

  /** Reads reaction and pin properties for a page of messages, 20 per `$batch` (issue #579). */
  async fetch_extended_properties(
    mailbox: MailboxRef,
    message_ids: readonly string[],
  ): Promise<Map<string, MessageExtendedProperties>> {
    return fetch_message_extended_properties(
      this._client,
      mailbox.mailbox_id,
      message_ids,
      IMMUTABLE_ID_PREFER,
    );
  }

  /**
   * Fetches a message's attachments, on the JSON fallback path only: a message
   * stored as MIME already carries its attachments inside the message bytes.
   *
   * File attachments above the Graph inline limit (~3 MB) arrive without
   * contentBytes, and item attachments never carry inline bytes at all, so both
   * are fetched individually from `/$value`, which streams raw bytes with no
   * size ceiling. Reference attachments are links with no content to fetch;
   * Graph answers `405` for their `/$value`, so they are never downloaded.
   */
  async fetch_attachments(mailbox: MailboxRef, message_id: string): Promise<MessageAttachment[]> {
    try {
      const url = `/users/${mailbox.mailbox_id}/messages/${message_id}/attachments`;
      const records = await collect_all_pages<GraphAttachmentRecord>(this._client, url);
      const attachments = map_attachments(records);

      for (let i = 0; i < attachments.length; i++) {
        const att = attachments[i]!;
        if (!needs_content_download(att)) continue;
        const content = await fetch_attachment_content(
          this._client,
          mailbox.mailbox_id,
          message_id,
          att.attachment_id,
          IMMUTABLE_ID_PREFER,
        );
        attachments[i] = resolve_downloaded_attachment(att, content);
      }
      return attachments;
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      throw err;
    }
  }
}
