import { inject, injectable } from 'inversify';
import type { Client } from '@microsoft/microsoft-graph-client';
import { GRAPH_CLIENT_TOKEN } from '@wisecom/atlas-m365-graph';
import type { RestoreConnector, AttachmentUpload, UploadSession } from '@wisecom/atlas-types';
import type { MailFolder, WellKnownMailFolder } from '@wisecom/atlas-types';
import {
  rethrow_if_access_denied,
  rethrow_if_mailbox_not_licensed,
  send_upload_chunk,
  upload_confirming_commit,
  with_graph_retry,
} from '@wisecom/atlas-m365-graph';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { create_folder_reader } from '@/adapters/graph-mail-folder-listing';
import { message_attachment_commit_target } from '@/adapters/graph-message-attachment-count';
import {
  find_child_folder_by_name,
  find_well_known_role,
} from '@/adapters/graph-restore-folder-lookup';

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

  /** Creates a mail folder at top-level or under a parent folder. */
  async create_mail_folder(
    _tenant_id: string,
    owner_id: string,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder> {
    const url = parent_folder_id
      ? `/users/${owner_id}/mailFolders/${parent_folder_id}/childFolders`
      : `/users/${owner_id}/mailFolders`;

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
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /** Finds a visible folder by display name under a parent, compared case-insensitively. */
  async find_child_mail_folder(
    _tenant_id: string,
    owner_id: string,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder | undefined> {
    try {
      return await find_child_folder_by_name(
        (url) => this.get_with_retry(url),
        owner_id,
        display_name,
        parent_folder_id,
      );
    } catch (err) {
      rethrow_if_mailbox_not_licensed(err);
      rethrow_if_access_denied(err);
      throw err;
    }
  }

  /** Returns the well-known role of a folder, or undefined when it is an ordinary folder. */
  async find_well_known_folder_role(
    _tenant_id: string,
    owner_id: string,
    folder_id: string,
  ): Promise<WellKnownMailFolder | undefined> {
    const read_folder = create_folder_reader((url) => this.get_with_retry(url), owner_id);
    return find_well_known_role(read_folder, folder_id);
  }

  /** Creates a message in the target folder. Returns the new Graph message ID. */
  async create_message(
    _tenant_id: string,
    owner_id: string,
    folder_id: string,
    message_body: Record<string, unknown>,
  ): Promise<string> {
    const url = `/users/${owner_id}/mailFolders/${folder_id}/messages`;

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
      throw err;
    }
  }

  /** Uploads a small attachment inline (<3 MB) or delegates to upload session. */
  async add_attachment(
    tenant_id: string,
    owner_id: string,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    if (attachment.content.length >= LARGE_ATTACHMENT_THRESHOLD) {
      await this.upload_large_attachment(tenant_id, owner_id, message_id, attachment);
      return;
    }

    const url = `/users/${owner_id}/messages/${message_id}/attachments`;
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
      throw err;
    }
  }

  /** Opens an upload session for a large attachment. */
  async create_upload_session(
    _tenant_id: string,
    owner_id: string,
    message_id: string,
    file_name: string,
    file_size: number,
  ): Promise<UploadSession> {
    const url = `/users/${owner_id}/messages/${message_id}/attachments/createUploadSession`;
    const payload = {
      AttachmentItem: {
        attachmentType: 'file',
        name: file_name,
        size: file_size,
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
   * the attachment creates it, so it is sent once except after a throttle response, and one that
   * ended ambiguously throws `UploadCommitUnknownError` (issue #891).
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

  /** Returns the total message count in a folder via Graph. */
  async count_folder_messages(
    _tenant_id: string,
    owner_id: string,
    folder_id: string,
  ): Promise<number> {
    const url = `/users/${owner_id}/mailFolders/${folder_id}?$select=totalItemCount`;
    const response = (await with_graph_retry(() => this._client.api(url).get())) as {
      totalItemCount?: number;
    };
    return response.totalItemCount ?? 0;
  }

  /** Lists messages in a folder with basic properties. */
  async list_folder_messages(
    _tenant_id: string,
    owner_id: string,
    folder_id: string,
    top: number,
  ): Promise<Array<{ subject: string; is_draft: boolean }>> {
    const url =
      `/users/${owner_id}/mailFolders/${folder_id}/messages` +
      `?$select=subject,isDraft&$top=${top}`;
    const response = (await with_graph_retry(() => this._client.api(url).get())) as {
      value?: Array<{ subject?: string; isDraft?: boolean }>;
    };
    return (response.value ?? []).map((m) => ({
      subject: m.subject ?? '(no subject)',
      is_draft: m.isDraft ?? true,
    }));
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
    tenant_id: string,
    owner_id: string,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    logger.debug(
      `Large attachment "${attachment.name}" (${attachment.content.length} bytes) -- using upload session`,
    );
    const target = message_attachment_commit_target(
      this._client,
      owner_id,
      message_id,
      attachment.name,
    );
    await upload_confirming_commit(target, () =>
      this.send_attachment_session(tenant_id, owner_id, message_id, attachment),
    );
  }

  /** Opens an upload session for one attachment and sends its content chunk by chunk. */
  private async send_attachment_session(
    tenant_id: string,
    owner_id: string,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    const session = await this.create_upload_session(
      tenant_id,
      owner_id,
      message_id,
      attachment.name,
      attachment.content.length,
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
