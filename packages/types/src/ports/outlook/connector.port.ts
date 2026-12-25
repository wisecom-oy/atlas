import type {
  ExtendedProperty,
  FollowUpFlag,
  MailAddress,
  MailboxPurpose,
} from '@/domain/outlook/manifest';
import type { AvailabilityProbeConnector } from '@/ports/shared/availability-probe.port';
import type { MailboxRef } from '@/ports/shared/mailbox-ref.port';

/**
 * Graph well-known mail folder names Atlas records on {@link MailFolder}.
 * Display names are localized, so these are the only reliable folder roles.
 */
export type WellKnownMailFolder =
  | 'inbox'
  | 'drafts'
  | 'sentitems'
  | 'deleteditems'
  | 'junkemail'
  | 'archive'
  | 'outbox'
  | 'conversationhistory'
  | 'searchfolders'
  | 'recoverableitemsdeletions';

export interface MailFolder {
  readonly folder_id: string;
  /** Leaf name as shown in Outlook, e.g. `2026`. */
  readonly display_name: string;
  /** Root-relative path with `/` between levels, e.g. `Inbox/Projects/2026`. */
  readonly folder_path: string;
  readonly parent_folder_id?: string | undefined;
  readonly total_item_count: number;
  /**
   * Exchange marks this folder hidden, so Outlook does not show it. Recorded
   * because a restored tree should not silently promote a hidden folder into a
   * visible one. Absent on manifests written before hidden folders were
   * enumerated at all.
   */
  readonly is_hidden?: boolean;
  /**
   * This folder lives in the Exchange Recoverable Items subtree, so its items
   * were deleted or are held rather than sitting in the visible mailbox. Kept
   * on the folder and on every entry it produces, because a restore must not
   * put deleted mail back by accident (issue #141).
   */
  readonly is_recoverable_items?: boolean;
  /** Graph well-known folder name when this folder is one, e.g. `inbox`, `sentitems`. */
  readonly well_known_name?: WellKnownMailFolder | undefined;
}

/**
 * Why a folder was left out of a backup.
 *
 * - `junk-excluded`: the operator asked for Junk Email to be skipped.
 * - `hidden-system-folder`: an Exchange-hidden folder holding client state
 *   rather than mail, such as `Conversation Action Settings`.
 */
export type FolderExclusionReason =
  | 'junk-excluded'
  | 'hidden-system-folder'
  /** A Recoverable Items subfolder whose items are not mail: Versions, Calendar Logging, Audits. */
  | 'recoverable-items-not-mail'
  /** A Recoverable Items subfolder Atlas does not know, reported rather than guessed at. */
  | 'recoverable-items-unrecognised'
  /**
   * Graph answered 404 for the folder's child listing: it was deleted while the folder tree was
   * read, so neither it nor anything beneath it was captured (issue #690).
   */
  | 'deleted-during-listing';

export interface ExcludedFolder {
  /** Root-relative path, matching {@link MailFolder.folder_path}. */
  readonly folder_path: string;
  readonly reason: FolderExclusionReason;
}

export interface MailFolderListOptions {
  /**
   * Skip Junk Email and its subtree. Junk is backed up by default: it is
   * evidence in a phishing or BEC investigation, and dropping it silently is
   * how a backup product ends up unable to answer "was it captured?".
   */
  readonly exclude_junk?: boolean;
  /**
   * Called once per pruned folder. The manifest records these, so a gap in a
   * backup is answerable from the backup itself rather than from the flags
   * whoever ran it happened to pass.
   */
  readonly on_excluded?: (excluded: ExcludedFolder) => void;
  /**
   * Also enumerate the Recoverable Items subtree: hard-deleted mail and items
   * kept only by a litigation hold or retention policy. Off by default, since
   * on a mailbox under hold the dumpster can rival the mailbox in size and
   * that cost should be a decision rather than a surprise.
   */
  readonly include_recoverable_items?: boolean;
}

export interface MailMessage {
  readonly message_id: string;
  readonly folder_id: string;
  /** Graph `subject`; absent when the delta item omits it, and `''` when the message has none. */
  readonly subject?: string | undefined;
  /** Graph `receivedDateTime`; absent when the delta item omits it, never substituted. */
  readonly received_at?: Date | undefined;
  /** Graph `from`; absent when Graph reports no sender address. */
  readonly from?: MailAddress | undefined;
  /** Graph `flag` when the message is flagged or completed; absent when it is not flagged. */
  readonly flag?: FollowUpFlag | undefined;
  readonly size_bytes: number;
  readonly raw_body: Buffer;
  readonly has_attachments: boolean;
}

/** The MAPI properties of one message that a backup reads beside its content. */
export interface MessageExtendedProperties {
  /** Outlook reaction properties; empty when the message has no reactions. */
  readonly reaction_properties: ExtendedProperty[];
  /** Renew-time properties that pin the message; empty when it is not pinned. */
  readonly pin_properties: ExtendedProperty[];
}

export interface DeltaSyncResult {
  readonly messages: MailMessage[];
  /** IDs of messages deleted or moved out of this folder since the last sync. */
  readonly removed_ids: string[];
  /**
   * Full @odata.deltaLink URL to pass to the next sync call. Empty when `on_page` stopped paging
   * before the final page, which is the only page that carries one. A round that runs to its end
   * without one is incomplete, so `fetch_delta` rejects it instead of returning it (issue #851).
   */
  readonly delta_link: string;
  /** True when the previous delta link was invalid and a full re-enumeration occurred. */
  readonly delta_reset: boolean;
}

/**
 * Called after each delta page with the page's converted messages.
 * Process messages inline for streaming. Return false to abort paging.
 */
export type DeltaPageCallback = (
  page_num: number,
  items_so_far: number,
  page_messages: MailMessage[],
) => Promise<boolean> | boolean | void;

export interface MessageAttachment {
  readonly attachment_id: string;
  readonly name: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly is_inline: boolean;
  readonly content: Buffer;
  readonly content_id: string;
  /**
   * True when the connector could not read the attachment's content, so the empty `content` is not
   * the attachment's own (issue #1073). Absent for an attachment that is genuinely empty.
   */
  readonly content_missing?: boolean | undefined;
}

/**
 * Graph reads of one mailbox's mail. Every method but `list_mailboxes` takes the mailbox as a
 * {@link MailboxRef}, followed by the folder or message it reads.
 */
export interface MailboxConnector extends AvailabilityProbeConnector<MailboxRef> {
  list_mailboxes(tenant_id: string): Promise<string[]>;

  /** Returns true if the mailbox exists in the tenant, false otherwise. */
  mailbox_exists(mailbox: MailboxRef): Promise<boolean>;

  /**
   * Resolves the mailbox purpose (user/shared/...) via mailboxSettings.
   * Optional: absent or resolving undefined means unknown; callers must treat both the same.
   */
  // ponytail: optional method — keeps ~10 existing MailboxConnector test literals compiling; make it required if a second caller ever needs it guaranteed
  get_mailbox_purpose?(mailbox: MailboxRef): Promise<MailboxPurpose | undefined>;

  list_mail_folders(mailbox: MailboxRef, options?: MailFolderListOptions): Promise<MailFolder[]>;

  /**
   * Fetches messages changed since the previous delta link.
   * Pass the full @odata.deltaLink URL from a prior sync, or omit for a full initial sync.
   * The optional on_page callback is invoked after each page for progress reporting.
   * Each message reaches on_page at most once per call, even when a rejected delta link forces a
   * full re-enumeration after earlier pages were handed over; removals read before that fallback
   * stay in `removed_ids`.
   */
  fetch_delta(
    mailbox: MailboxRef,
    folder_id: string,
    prev_delta_link?: string | undefined,
    on_page?: DeltaPageCallback | undefined,
    page_size?: number | undefined,
  ): Promise<DeltaSyncResult>;

  fetch_message(mailbox: MailboxRef, message_id: string): Promise<MailMessage>;

  /**
   * Fetches the message's RFC 5322 MIME via `GET /messages/{id}/$value` — the
   * bytes that transited SMTP, including the Received chain, DKIM/SPF results,
   * threading headers, and any S/MIME payload. Attachments are embedded.
   * Resolves undefined when the connector has no MIME to offer, so callers
   * fall back to the JSON payload rather than losing the message (issue #50).
   * Rejects with `MimeUnavailableError` when Exchange answered with an error
   * that is permanent for this item even though its status is 5xx (issue #812).
   * Rejects otherwise when the capture failed for a reason a later attempt may
   * not hit, such as a throttle or 5xx that outlasted the retries (issue #614),
   * a `4xx` that does not prove the item has no MIME (issue #849), or a body
   * that stayed empty. Never resolves an empty buffer (issue #848).
   */
  // ponytail: optional method — keeps existing MailboxConnector test literals compiling; make it required when a second caller needs it guaranteed
  fetch_mime?(mailbox: MailboxRef, message_id: string): Promise<Buffer | undefined>;

  /**
   * Fetches the Outlook reaction and pin properties, which neither MIME nor the delta payload
   * carries, for a page of messages at once (issues #481, #513, #579). The map holds an entry per
   * message that was read, with empty lists when it has none; a message missing from the map could
   * not be read. Resolves undefined when the connector cannot read them at all.
   */
  // ponytail: optional for the same reason as fetch_mime
  fetch_extended_properties?(
    mailbox: MailboxRef,
    message_ids: readonly string[],
  ): Promise<Map<string, MessageExtendedProperties> | undefined>;

  /** Fetches file attachments for a message, decoding contentBytes from base64. */
  fetch_attachments(mailbox: MailboxRef, message_id: string): Promise<MessageAttachment[]>;
}
