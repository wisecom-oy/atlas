import type { MailboxStatusResult } from '@wisecom/atlas-types';
import { print_status_report } from '@/commands/shared/mailbox-status-presenter';

/** Prints an Outlook status result through the presenter Calendar and Contacts status share. */
export async function print_mailbox_status(result: MailboxStatusResult): Promise<void> {
  await print_status_report({
    subject: 'Mailbox is',
    item_label: 'Folder',
    last_backup_at: result.last_backup_at,
    last_snapshot_id: result.last_snapshot_id,
    is_up_to_date: result.is_up_to_date,
    total_pending_changes: result.total_pending_changes,
    pending_capped: result.pending_capped,
    total_items: result.total_folders,
    items: result.folders.map((folder) => ({ ...folder, name: folder.folder_name })),
  });
}
