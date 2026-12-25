import { MissingGraphPermissionsError, type GraphCalendar } from '@wisecom/atlas-types';

import { error_message } from '@/services/shared/error-message';

/**
 * Whether a backup reads this calendar. A read-only calendar (Birthdays, a read-only share) is
 * skipped, since restore could not write it back, unless the previous snapshot holds it: skipping
 * a calendar that turned read-only would record events Microsoft 365 still has as removed (#1132).
 * The default calendar is always read: losing it to a misreported `canEdit` is data loss.
 */
export function is_backed_up_calendar(
  calendar: GraphCalendar,
  in_previous_snapshot: boolean,
): boolean {
  return calendar.can_edit || calendar.is_default || in_previous_snapshot;
}

/**
 * Runs one read of a calendar, turning a missing-permission refusal of a read-only calendar into
 * an ordinary error, so the calendar fails on its own. The listing before it needed the same
 * permission, so the refusal comes from the reduced share and says nothing about the mailbox's
 * other calendars.
 */
export async function contain_read_only_refusal<T>(
  calendar: GraphCalendar | undefined,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (err) {
    const turned_read_only = calendar?.can_edit === false && !calendar.is_default;
    if (!turned_read_only || !(err instanceof MissingGraphPermissionsError)) throw err;
    throw new Error(
      `the calendar is now read-only and Microsoft Graph refused to read it: ${error_message(err)}`,
      { cause: err },
    );
  }
}
