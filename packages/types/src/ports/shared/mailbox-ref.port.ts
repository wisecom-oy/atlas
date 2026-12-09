/**
 * The Exchange mailbox a connector call reads from or writes to (issue #1083). Connector ports take
 * it in place of separate tenant and mailbox strings, so a restore that writes into a different
 * mailbox than it read from cannot pass one for the other without naming the field.
 */
export interface MailboxRef {
  readonly tenant_id: string;
  /** The mailbox owner as Graph addresses it in `/users/{id}`. */
  readonly mailbox_id: string;
}
