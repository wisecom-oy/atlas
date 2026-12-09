import type { MailboxConnector, MailboxRef } from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';

/** Fails fast if the mailbox does not exist in the tenant. */
export async function assert_mailbox_exists(
  connector: MailboxConnector,
  mailbox: MailboxRef,
): Promise<void> {
  const exists = await connector.mailbox_exists(mailbox);
  if (!exists) {
    throw new NotFoundError(
      `Mailbox "${mailbox.mailbox_id}" does not exist in the tenant. ` +
        `Verify the email address and try again.`,
    );
  }
}
