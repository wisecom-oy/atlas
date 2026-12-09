import type { ContactsMailboxStats } from '@/domain/stats/full-snapshot-stats';

export interface ContactsStatsUseCase {
  /**
   * Reports one mailbox's Contacts backup statistics from its summary index and newest manifest.
   * Reads storage only.
   *
   * @throws UnreadableObjectsError naming each manifest that could not be read: a rowless one in
   *   the history, or the newest one.
   * @throws NotFoundError when the newest manifest is removed after the summary index listed it.
   */
  get_contacts_stats(tenant_id: string, mailbox_id: string): Promise<ContactsMailboxStats>;
}
