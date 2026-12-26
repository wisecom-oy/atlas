import type { DeltaPageLimit } from '@/ports/shared/delta-page-limit.port';
import type { AvailabilityProbeConnector } from '@/ports/shared/availability-probe.port';
import type { MailboxRef } from '@/ports/shared/mailbox-ref.port';

/** Raw Graph contact JSON. Kept untyped past `id` so a backup preserves every property Graph returns. */
export type GraphContactPayload = Readonly<Record<string, unknown>> & { readonly id: string };

export interface GraphContactFolder {
  readonly id: string;
  readonly display_name: string;
  /** Display-name chain below the default Contacts folder; empty for the default folder. */
  readonly path: readonly string[];
}

export interface ContactFolderDelta {
  readonly upserted: readonly GraphContactPayload[];
  readonly removed_ids: readonly string[];
  /** The link to resume from. Empty when `capped`, since only the final page carries one. */
  readonly delta_link: string;
  /**
   * True when a `DeltaPageLimit` stopped the read before its final page: the changes are then the
   * first pages only. Never set on a read without a limit.
   */
  readonly capped?: boolean;
  /**
   * True when the stored delta link was rejected and the folder was re-read from scratch.
   * `upserted` is then the complete folder content and anything absent from it is gone.
   */
  readonly reset: boolean;
}

/**
 * Graph access for a mailbox's personal contacts. Every method takes the mailbox as a
 * {@link MailboxRef}, followed by the folder or contact it reads or writes. A restore builds the ref
 * from its target mailbox, never from the mailbox the snapshot was read from.
 */
export interface ContactsConnector extends AvailabilityProbeConnector<MailboxRef> {
  /** Lists the default Contacts folder first, then every descendant folder. */
  list_contact_folders(mailbox: MailboxRef): Promise<GraphContactFolder[]>;

  /**
   * Reads one folder by id, with its display-name path below the default Contacts folder.
   * Undefined when Graph confirmed it gone with a 404 on every read.
   */
  find_contact_folder(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<GraphContactFolder | undefined>;

  /** Reads one folder's contact changes since `delta_link`, or the full folder when absent. */
  fetch_contact_delta(
    mailbox: MailboxRef,
    folder_id: string,
    delta_link?: string,
    limit?: DeltaPageLimit,
  ): Promise<ContactFolderDelta>;

  /**
   * Lists the ids of a folder's contacts that carry an attachment. Exchange stores a contact photo
   * as an attachment, so a contact outside this set has no photo and needs no photo request.
   */
  list_contact_ids_with_attachments(
    mailbox: MailboxRef,
    folder_id: string,
  ): Promise<ReadonlySet<string>>;

  /**
   * Returns the contact's photo bytes, or `undefined` when Graph answers `404`. That answer is not
   * proof the contact has no photo: Graph also returns it during incidents, so the caller decides.
   */
  fetch_contact_photo(
    mailbox: MailboxRef,
    folder_id: string,
    contact_id: string,
  ): Promise<Uint8Array | undefined>;

  /** Lists the contacts currently in a folder, used by restore to detect existing contacts. */
  list_folder_contacts(mailbox: MailboxRef, folder_id: string): Promise<GraphContactPayload[]>;

  /** Creates a child folder under `parent_folder_id` and returns it. */
  create_contact_folder(
    mailbox: MailboxRef,
    parent_folder_id: string,
    display_name: string,
  ): Promise<GraphContactFolder>;

  /** Creates a contact in a folder and returns its new ID. */
  create_contact(
    mailbox: MailboxRef,
    folder_id: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<string>;

  /** Sets a contact's photo. */
  upload_contact_photo(
    mailbox: MailboxRef,
    folder_id: string,
    contact_id: string,
    photo: Uint8Array,
  ): Promise<void>;

  /** Changes only the fields and extended properties `patch` names. */
  update_contact(
    mailbox: MailboxRef,
    folder_id: string,
    contact_id: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<void>;
}
