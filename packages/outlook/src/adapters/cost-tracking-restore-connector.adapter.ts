/**
 * Decorator around RestoreConnector that labels every Graph request a restore
 * makes, so the transport-level cost counter can charge it correctly.
 *
 * All restore operations target the Outlook service pool (Exchange Online mail,
 * folder, and attachment endpoints). Upload bytes are measured at the transport
 * from the request body rather than declared here: a resumable chunk that is
 * retried is sent twice, and the tenant's 150 MB / 5-minute upload window is
 * charged twice for it.
 *
 * @see https://learn.microsoft.com/en-us/graph/throttling-limits#outlook-service-limits
 */

import type {
  AttachmentBodyLink,
  AttachmentUpload,
  RestoreConnector,
  UploadSession,
} from '@wisecom/atlas-types';
import type { MailboxRef, MailFolder, WellKnownMailFolder } from '@wisecom/atlas-types';
import { run_with_graph_operation } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';

export class CostTrackingRestoreConnector implements RestoreConnector {
  private readonly _inner: RestoreConnector;

  constructor(inner: RestoreConnector) {
    this._inner = inner;
  }

  async create_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder> {
    return run_with_graph_operation({ pool: 'outlook', request_type: 'create_folder' }, () =>
      this._inner.create_mail_folder(mailbox, display_name, parent_folder_id),
    );
  }

  async find_child_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder | undefined> {
    return run_with_graph_operation({ pool: 'outlook', request_type: 'find_child_folder' }, () =>
      this._inner.find_child_mail_folder(mailbox, display_name, parent_folder_id),
    );
  }

  async find_well_known_folder_role(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<WellKnownMailFolder | undefined> {
    return run_with_graph_operation(
      { pool: 'outlook', request_type: 'read_well_known_folder' },
      () => this._inner.find_well_known_folder_role(mailbox, folder_id),
    );
  }

  async create_message(
    mailbox: MailboxRef,
    folder_id: string,
    message_body: Record<string, unknown>,
  ): Promise<string> {
    return run_with_graph_operation({ pool: 'outlook', request_type: 'create_message' }, () =>
      this._inner.create_message(mailbox, folder_id, message_body),
    );
  }

  async add_attachment(
    mailbox: MailboxRef,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void> {
    return run_with_graph_operation({ pool: 'outlook', request_type: 'add_attachment' }, () =>
      this._inner.add_attachment(mailbox, message_id, attachment),
    );
  }

  async create_upload_session(
    mailbox: MailboxRef,
    message_id: string,
    file_name: string,
    file_size: number,
    body_link?: AttachmentBodyLink,
  ): Promise<UploadSession> {
    return run_with_graph_operation(
      { pool: 'outlook', request_type: 'create_upload_session' },
      () => this._inner.create_upload_session(mailbox, message_id, file_name, file_size, body_link),
    );
  }

  async upload_attachment_chunk(
    upload_url: string,
    chunk: Buffer,
    range_start: number,
    total_size: number,
  ): Promise<void> {
    return run_with_graph_operation({ pool: 'outlook', request_type: 'upload_chunk' }, () =>
      this._inner.upload_attachment_chunk(upload_url, chunk, range_start, total_size),
    );
  }
}
