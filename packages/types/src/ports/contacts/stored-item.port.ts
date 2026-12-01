import type { GraphContactPayload } from '@/ports/contacts/connector.port';

/** One contact as a snapshot stored it, read from storage only. */
export interface ContactsStoredContact {
  readonly snapshot_id: string;
  readonly contact_id: string;
  readonly folder_id: string;
  /** Display-name chain of the contact's folder below the default Contacts folder; empty for it. */
  readonly folder_path: readonly string[];
  readonly display_name?: string | undefined;
  /** Whether the snapshot holds a photo for the contact, readable with `read_contact_photo`. */
  readonly has_photo: boolean;
  /** The contact exactly as Microsoft Graph returned it. Its keys are never converted. */
  readonly contact: GraphContactPayload;
}

/** A stored contact photo. */
export interface ContactsStoredPhoto {
  readonly snapshot_id: string;
  readonly contact_id: string;
  /** `image/jpeg`, `image/png` or `image/gif` judged from the bytes, else undefined. */
  readonly content_type?: string | undefined;
  readonly content: Buffer;
}
