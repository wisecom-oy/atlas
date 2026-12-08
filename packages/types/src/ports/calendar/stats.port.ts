import type { CalendarMailboxStats } from '@/domain/stats/full-snapshot-stats';

export interface CalendarStatsUseCase {
  /**
   * Reports one mailbox's Calendar backup statistics from its summary index and newest manifest.
   * Reads storage only.
   *
   * @throws UnreadableObjectsError naming each manifest that could not be read: a rowless one in
   *   the history, or the newest one.
   * @throws NotFoundError when the newest manifest is removed after the summary index listed it.
   */
  get_calendar_stats(tenant_id: string, mailbox_id: string): Promise<CalendarMailboxStats>;
}
