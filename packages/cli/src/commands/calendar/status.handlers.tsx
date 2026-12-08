import type { Container } from 'inversify';
import { Box } from 'ink';
import type { CalendarStatusResult, CalendarStatusUseCase } from '@wisecom/atlas-types';
import { CALENDAR_STATUS_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { report_unreadable_keys } from '@/command-unreadable-objects';
import type { CalendarTenantOptions } from '@/commands/calendar/command.handlers';
import { resolve_tenant_id } from '@/commands/onedrive/command.handlers';
import { print_status_report, type StatusReport } from '@/commands/shared/mailbox-status-presenter';
import { resolve_owner } from '@/commands/shared/owner-resolution';
import { report_failed_peeks } from '@/commands/shared/status-peek-outcome';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { KeyValueList } from '@/ui/components/key-value-list';
import { render_static_view } from '@/ui/render';

export interface CalendarStatusCommandOptions extends CalendarTenantOptions {
  mailbox: string;
}

/** Peeks at each calendar's pending changes without moving the sync checkpoint, and prints them. */
export async function execute_calendar_status(
  container: Container,
  options: CalendarStatusCommandOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const status = container.get<CalendarStatusUseCase>(CALENDAR_STATUS_USE_CASE_TOKEN);
  await render_static_view(
    <Box flexDirection="column">
      <Banner title={banner_title('calendar', 'Status')} />
      <KeyValueList
        items={[
          { label: 'Tenant', value: tenant_id },
          { label: 'Mailbox', value: options.mailbox },
        ]}
      />
    </Box>,
  );

  const mailbox = await resolve_owner(container, tenant_id, options.mailbox);
  const result = await status.check_calendar_status(tenant_id, mailbox.object_id);
  await print_status_report(calendar_status_report(result));
  report_unreadable_keys(result.unreadable_keys);
  report_failed_peeks(result.calendars, 'Calendar');
}

/** Maps a calendar status result onto the report the status presenter prints. */
function calendar_status_report(result: CalendarStatusResult): StatusReport {
  return {
    subject: 'Calendars are',
    item_label: 'Calendar',
    last_backup_at: result.last_backup_at,
    last_snapshot_id: result.last_snapshot_id,
    is_up_to_date: result.is_up_to_date,
    total_pending_changes: result.total_pending_changes,
    pending_capped: result.pending_capped,
    total_items: result.total_calendars,
    items: result.calendars.map((calendar) => ({ ...calendar, name: calendar.calendar_name })),
  };
}
