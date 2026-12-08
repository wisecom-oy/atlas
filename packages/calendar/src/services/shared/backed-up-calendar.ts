import type { GraphCalendar } from '@wisecom/atlas-types';

/**
 * Whether a backup reads this calendar. Read-only calendars (Birthdays, read-only shares) are
 * skipped, since restore could not write them back. The default calendar is always read: losing it
 * to a misreported `canEdit` is data loss.
 */
export function is_backed_up_calendar(calendar: GraphCalendar): boolean {
  return calendar.can_edit || calendar.is_default;
}
