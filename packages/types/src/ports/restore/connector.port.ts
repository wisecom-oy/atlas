import type { MailFolder, WellKnownMailFolder } from '@/ports/outlook/connector.port';
import type { MailboxRef } from '@/ports/shared/mailbox-ref.port';

export interface AttachmentUpload {
  readonly name: string;
  readonly content_type: string;
  readonly content: Buffer;
  readonly is_inline: boolean;
  readonly content_id?: string;
}

/** How the message body shows an attachment: whether it is inline, and the `cid:` name it has. */
export type AttachmentBodyLink = Pick<AttachmentUpload, 'is_inline' | 'content_id'>;

export interface UploadSession {
  readonly upload_url: string;
  readonly expiration: string;
}

/**
 * Graph writes into the mailbox an Outlook restore targets. Every method but
 * `upload_attachment_chunk` takes that mailbox as a {@link MailboxRef}, which the restore builds
 * from its target and never from the mailbox it read the snapshot of.
 */
export interface RestoreConnector {
  /**
   * Creates a mail folder under msgFolderRoot (top-level) or under a parent. Under a parent that
   * already holds the name, returns the folder that has it.
   */
  create_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder>;

  /**
   * Finds a visible folder directly under msgFolderRoot (top-level) or under a parent by display
   * name, compared as Exchange compares folder names, so case is ignored. Undefined when absent.
   */
  find_child_mail_folder(
    mailbox: MailboxRef,
    display_name: string,
    parent_folder_id?: string,
  ): Promise<MailFolder | undefined>;

  /** Returns the well-known role of a folder, such as `inbox`, or undefined when it has none. */
  find_well_known_folder_role(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<WellKnownMailFolder | undefined>;

  /** Creates a message in the specified folder. Returns the new message ID. */
  create_message(
    mailbox: MailboxRef,
    folder_id: string,
    message_body: Record<string, unknown>,
  ): Promise<string>;

  /** Uploads a small attachment (<3 MB) inline as base64. */
  add_attachment(
    mailbox: MailboxRef,
    message_id: string,
    attachment: AttachmentUpload,
  ): Promise<void>;

  /**
   * Opens an upload session for a large attachment (>=3 MB). `body_link` gives the attachment its
   * inline flag and content id; without it the attachment is a listed file.
   */
  create_upload_session(
    mailbox: MailboxRef,
    message_id: string,
    file_name: string,
    file_size: number,
    body_link?: AttachmentBodyLink,
  ): Promise<UploadSession>;

  /** Uploads a chunk to an active upload session. */
  upload_attachment_chunk(
    upload_url: string,
    chunk: Buffer,
    range_start: number,
    total_size: number,
  ): Promise<void>;
}
