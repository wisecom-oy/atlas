import type { MailboxRef } from '@wisecom/atlas-types';

/** The mailbox a full-snapshot backup or status peek reads, as its run names it. */
export interface FullSnapshotOwner {
  readonly tenant_id: string;
  readonly mailbox_id: string;
}

/** The mailbox a full-snapshot restore writes into, as its run names it. */
export interface FullSnapshotRestoreDestination {
  readonly tenant_id: string;
  readonly target_mailbox_id: string;
}

/** The connector reference for the mailbox a backup or status peek reads. */
export function full_snapshot_owner_ref(owner: FullSnapshotOwner): MailboxRef {
  return { tenant_id: owner.tenant_id, mailbox_id: owner.mailbox_id };
}

/**
 * The connector reference for the mailbox a restore writes into (issue #1083). The shared restore
 * maps containers through it, and Calendar and Contacts build the mailbox of every restore write
 * and target read with it.
 */
export function full_snapshot_target_ref(destination: FullSnapshotRestoreDestination): MailboxRef {
  return { tenant_id: destination.tenant_id, mailbox_id: destination.target_mailbox_id };
}
