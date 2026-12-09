import type { MailboxRef } from '@wisecom/atlas-types';
import type { SourceMailbox } from '@/services/shared/mailbox-entry-resolver';

/** The connector reference for the mailbox a backup, status peek or restore source names. */
export function owner_mailbox_ref(owner: SourceMailbox): MailboxRef {
  return { tenant_id: owner.tenant_id, mailbox_id: owner.owner_id };
}
