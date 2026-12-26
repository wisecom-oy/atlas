import type { Container } from 'inversify';
import { Box } from 'ink';
import { logger } from '@wisecom/atlas-core';
import type { CalendarSaveResult, CalendarSaveUseCase } from '@wisecom/atlas-types';
import { CALENDAR_SAVE_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { install_interrupt_gate } from '@/adapters/interrupt-gate';
import { report_run_outcome } from '@/command-run-outcome';
import type { CalendarTenantOptions } from '@/commands/calendar/command.handlers';
import { resolve_tenant_id } from '@/commands/onedrive/command.handlers';
import { confirm_output_overwrite } from '@/commands/shared/output-overwrite-guard';
import { resolve_stored_owner } from '@/commands/shared/owner-resolution';
import { report_save_destination } from '@/commands/shared/save-destination-report';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { KeyValueList } from '@/ui/components/key-value-list';
import { render_static_view } from '@/ui/render';

export interface CalendarSaveCommandOptions extends CalendarTenantOptions {
  mailbox: string;
  snapshot: string;
  output?: string;
  outputMode?: number;
  yes?: boolean;
}

/** Saves one calendar snapshot as a zip of iCalendar files, read from storage only. */
export async function execute_calendar_save(
  container: Container,
  options: CalendarSaveCommandOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  if (!(await confirm_output_overwrite(options.output, options.yes))) return;
  const mailbox = await resolve_stored_owner(container, tenant_id, options.mailbox);
  const save = container.get<CalendarSaveUseCase>(CALENDAR_SAVE_USE_CASE_TOKEN);
  const gate = install_interrupt_gate('Stopping the export after the current event');
  let result: CalendarSaveResult;
  try {
    result = await save.save_snapshot(tenant_id, mailbox.object_id, {
      snapshot_id: options.snapshot,
      ...(options.output ? { output_path: options.output } : {}),
      ...(options.outputMode === undefined ? {} : { output_mode: options.outputMode }),
      should_interrupt: gate.should_interrupt,
      abort_signal: gate.abort_signal,
    });
  } finally {
    gate.dispose();
  }

  await render_static_view(
    <Box flexDirection="column">
      <Banner title={banner_title('calendar', 'Save')} />
      <KeyValueList
        items={[
          { label: 'Snapshot', value: result.snapshot_id },
          { label: 'Calendars saved', value: String(result.calendars_saved) },
          { label: 'Events saved', value: String(result.events_saved) },
          { label: 'Attachments saved', value: String(result.attachments_saved) },
        ]}
      />
    </Box>,
  );
  if (result.warnings.length > 0) {
    logger.warn('Not expressed in the .ics files (the stored JSON in the archive holds it):');
  }
  report_run_outcome(
    { errors: result.errors, warnings: result.warnings, interrupted: result.interrupted },
    'event',
  );
  report_save_destination(result, 'calendar.json');
}
