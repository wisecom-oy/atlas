import { inject, injectable } from 'inversify';
import type { Client } from '@microsoft/microsoft-graph-client';
import { GRAPH_CLIENT_TOKEN } from '@wisecom/atlas-m365-graph';
import type {
  AttachmentBodyLink,
  AttachmentUpload,
  RestoreConnector,
  UploadSession,
} from '@wisecom/atlas-types';
import type { MailboxRef, MailFolder, WellKnownMailFolder } from '@wisecom/atlas-types';
import {
  rethrow_if_access_denied,
  rethrow_if_mailbox_not_licensed,
  rethrow_if_mailbox_refused,
  send_upload_chunk,
  upload_confirming_commit,
  with_graph_retry,
} from '@wisecom/atlas-m365-graph';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { create_folder_reader } from '@/adapters/graph-mail-folder-listing';
import { rethrow_if_create_too_large } from '@/adapters/graph-create-size-refusal';
import { message_attachment_commit_target } from '@/adapters/graph-message-attachment-count';
import {
  find_child_folder_by_name,
  find_well_known_role,
} from '@/adapters/graph-restore-folder-lookup';
import { create_folder_settling_outcome } from '@/adapters/graph-folder-create-recovery';

const LARGE_ATTACHMENT_THRESHOLD = 3 * 1024 * 1024;
const UPLOAD_CHUNK_SIZE = 13 * 320 * 1024; // ~4 MiB; Graph API requires multiples of 320 KiB

/**
 * Retry policy for a POST that creates a folder, message or attachment. Sending one again after a
 * 5xx or a timeout can create a second copy, so only a throttle response is retried (issue #624).
 * Opening an upload session is not covered: a spare session creates nothing and expires on its
 * own. The session's final chunk creates the attachment and follows `send_upload_chunk` instead.
 */
// Sent once, and once sent finished: a create cut off mid-flight may still have landed (#682).
const CREATE_ONCE = { idempotent: false, complete_in_flight: true } as const;

interface GraphFolderResponse {
  id?: string;
  displayName?: string;
  parentFolderId?: string;
  totalItemCount?: number;
}

interface GraphMessageResponse {
  id?: string;
}

interface GraphUploadSessionResponse {
  uploadUrl?: string;
  expirationDateTime?: string;
}

@injectable()
export class GraphRestoreConnector implements RestoreConnector {
  constructor(@inject(GRAPH_CLIENT_TOKEN) private readonly _client: Client) {}

  /**
   * Creates a mail folder at top-level or under a parent folder. A create that ended without a clear
   * answer is looked up and sent at most once more, and under a parent a folder that already has
   * the name is returned instead (issue #1167).
   */
  async create_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder> {
    return create_folder_settling_outcome({
      create: () => this.post_mail_folder(mailbox, display_name, parent_folder_id),
      find: () => this.find_child_mail_folder(mailbox, display_name, parent_folder_id),
      may_use_existing: parent_folder_id !== undefined,
    });
  }

  /** Sends one folder create, repeated only on a throttle response. */
  private async post_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder> {
    const url = parent_folder_id
      ? `/users/${mailbox.mailbox_id}/mailFolders/${parent_folder_id}/childFolders`
      : `/users/${mailbox.mailbox_id}/mailFolders`;

    try {
      const response = (await with_graph_retry(
        (signal) =>
          this._client.api(url).option('signal', signal).post({ displayName: display_name }),
        CREATE_ONCE,
      )) as GraphFolderResponse;

      const created_name = response.displayName ?? display_name;
      return {
        folder_id: response.id ?? '',
        display_name: created_name,
        // Freshly created folder: the caller owns the surrounding hierarchy, so
        // the path it knows about is just this folder's own name.
        folder_path: created_name,
        parent_folder_id: response.parentFolderId ?? parent_folder_id,
        total_item_count: response.totalItemCount ?? 0,
      };
    } catch (err) {
      await this.rethrow_folder_failure(err, mailbox, parent_folder_id);
      throw err;
    }
  }

  /** Finds a visible folder by display name under a parent, compared case-insensitively. */
  async find_child_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder | undefined> {
    try {
      return await find_child_folder_by_name(
        (url) => this.get_with_retry(url),
        mailbox.mailbox_id,
        display_name,
        parent_folder_id,
      );
    } catch (err) {
      await this.rethrow_folder_failure(err, mailbox, parent_folder_id);
      throw err;
    }
  }

  /**
   * Rethrows a folder call's failure as a typed error when it has one. A restore starts with a
   * top-level folder, so a `403` there is where a refused mailbox shows (issue #1168).
   */
  private async rethrow_folder_failure(
    err: unknown,
    mailbox: MailboxRef,
    parent_folder_id: string | undefined,
  ): Promise<void> {
    rethrow_if_mailbox_not_licensed(err);
    if (parent_folder_id === undefined) {
      await rethrow_if_mailbox_refused(this._client, err, {
        mailbox_id: mailbox.mailbox_id,
        roles: ['Mail.ReadWrite'],
      });
    }
    rethrow_if_access_denied(err);
  }

  /** Returns the well-known role of a folder, or undefined when it is an ordinary folder. */
  async find_well_known_folder_role(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<WellKnownMailFolder | undefined> {
    const read_folder = create_folder_reader((url) => this.get_with_retry(url), mailbox.mailbox_id);
    return find_well_known_role(read_folder, folder_id);
  }

  /** Creates a message in the target folder. Returns the new Graph message ID. */
  async create_message(
    mailbox: MailboxRef,
    folder_id: string,
    message_body: Record<string, unknown>,
  ): Promise<string> {
    const url = `/users/${mailbox.mailbox_id}/mailFolders/${folder_id}/messages`;

    try {
      const response = (await with_graph_retry(
        (signal) => this._client.api(url).option('signal', signal).post(message_body),
        CREATE_ONCE,
      )) as GraphMessageResponse;

      if (!response.id) throw new Error('Graph returned no message ID after create');
      return response.id;
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      rethrow_if_create_too_large(err, message_body);
      throw err;
    }
  }

  /** Uploads a small attachment inline (<3 MB) or delegates to upload session. */
  async add_attachment(
    mailbox: MailboxRef,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    if (attachment.content.length >= LARGE_ATTACHMENT_THRESHOLD) {
      await this.upload_large_attachment(mailbox, message_id, attachment);
      return;
    }

    const url = `/users/${mailbox.mailbox_id}/messages/${message_id}/attachments`;
    const payload: Record<string, unknown> = {
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: attachment.name,
      contentType: attachment.content_type,
      contentBytes: attachment.content.toString('base64'),
      isInline: attachment.is_inline,
    };

    if (attachment.content_id) {
      payload['contentId'] = attachment.content_id;
    }

    try {
      await with_graph_retry(
        (signal) => this._client.api(url).option('signal', signal).post(payload),
        CREATE_ONCE,
      );
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      rethrow_if_create_too_large(err, payload);
      throw err;
    }
  }

  /** Opens an upload session for a large attachment, inline in the body when `body_link` says so. */
  async create_upload_session(
    mailbox: MailboxRef,
    message_id: string,
    file_name: string,
    file_size: number,
    body_link?: AttachmentBodyLink,
  ): Promise<UploadSession> {
    const url = `/users/${mailbox.mailbox_id}/messages/${message_id}/attachments/createUploadSession`;
    const payload = {
      AttachmentItem: {
        attachmentType: 'file',
        name: file_name,
        size: file_size,
        ...(body_link ? { isInline: body_link.is_inline } : {}),
        ...(body_link?.content_id ? { contentId: body_link.content_id } : {}),
      },
    };

    try {
      const response = (await with_graph_retry((signal) =>
        this._client.api(url).option('signal', signal).post(payload),
      )) as GraphUploadSessionResponse;

      if (!response.uploadUrl) throw new Error('Graph returned no uploadUrl for session');
      return { upload_url: response.uploadUrl, expiration: response.expirationDateTime ?? '' };
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /**
   * Uploads a single chunk to an active upload session via PUT. The chunk that reaches the end of
   * the attachment creates it, so `send_upload_chunk` repeats it only after a refusal that created
   * nothing, and one that ended ambiguously throws `UploadCommitUnknownError` (issue #891).
   */
  async upload_attachment_chunk(
    upload_url: string,
    chunk: Buffer,
    range_start: number,
    total_size: number,
  ): Promise<void> {
    const range_end = range_start + chunk.length - 1;
    const content_range = `bytes ${range_start}-${range_end}/${total_size}`;
    const role = range_end === total_size - 1 ? 'commit' : 'intermediate';

    await send_upload_chunk(
      { role, range: content_range, bytes: chunk.length, item: 'attachment' },
      (signal) =>
        this._client
          .api(upload_url)
          .option('signal', signal)
          .header('Content-Range', content_range)
          .header('Content-Length', String(chunk.length))
          .put(chunk),
    );
  }

  /** One idempotent Graph GET under the default retry policy. */
  private get_with_retry(url: string): Promise<unknown> {
    return with_graph_retry((signal) => this._client.api(url).option('signal', signal).get());
  }

  /**
   * Handles large attachments by chunking through an upload session. A final chunk that ended
   * ambiguously is settled by reading the message's attachments before it is reported unknown.
   */
  private async upload_large_attachment(
    mailbox: MailboxRef,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    logger.debug(
      `Large attachment "${attachment.name}" (${attachment.content.length} bytes) -- using upload session`,
    );
    const target = message_attachment_commit_target(
      this._client,
      mailbox.mailbox_id,
      message_id,
      attachment.name,
    );
    await upload_confirming_commit(target, () =>
      this.send_attachment_session(mailbox, message_id, attachment),
    );
  }

  /** Opens an upload session for one attachment and sends its content chunk by chunk. */
  private async send_attachment_session(
    mailbox: MailboxRef,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    const session = await this.create_upload_session(
      mailbox,
      message_id,
      attachment.name,
      attachment.content.length,
      attachment,
    );

    let offset = 0;
    while (offset < attachment.content.length) {
      const end = Math.min(offset + UPLOAD_CHUNK_SIZE, attachment.content.length);
      const chunk = attachment.content.subarray(offset, end);
      await this.upload_attachment_chunk(
        session.upload_url,
        chunk,
        offset,
        attachment.content.length,
      );
      offset = end;
    }
  }
}
