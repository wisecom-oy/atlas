import type { Container } from 'inversify';
import { logger } from '@wisecom/atlas-core';
import type { CalendarCatalogUseCase, CalendarSnapshotManifest } from '@wisecom/atlas-types';
import { CALENDAR_CATALOG_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { format_bytes } from '@/command-formatters';
import type { CalendarTenantOptions } from '@/commands/calendar/command.handlers';
import { event_entry_line, print_stored_event } from '@/commands/calendar/stored-event.view';
import { resolve_tenant_id } from '@/commands/onedrive/command.handlers';
import { print_json, run_with_json_logging } from '@/commands/shared/json-output';
import { resolve_stored_owner } from '@/commands/shared/owner-resolution';
import { print_snapshot_entry_lines } from '@/commands/shared/snapshot-entry-lines';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { render_static_view } from '@/ui/render';

export interface CalendarListEntriesOptions extends CalendarTenantOptions {
  mailbox: string;
  snapshot: string;
  all?: boolean;
  subjects?: boolean;
}

export interface CalendarReadCommandOptions extends CalendarTenantOptions {
  mailbox: string;
  snapshot: string;
  event: string;
  json?: boolean;
}

/**
 * Lists the events of one calendar snapshot, each with the ID `restore --event` and `read --event`
 * take. Reads that snapshot's manifest from storage only.
 */
export async function execute_calendar_list_entries(
  container: Container,
  options: CalendarListEntriesOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const mailbox = await resolve_stored_owner(container, tenant_id, options.mailbox);
  const catalog = container.get<CalendarCatalogUseCase>(CALENDAR_CATALOG_USE_CASE_TOKEN);
  const manifest = await catalog.get_calendar_snapshot(
    tenant_id,
    mailbox.object_id,
    options.snapshot,
  );

  await render_static_view(<Banner title={banner_title('calendar', 'Snapshot')} />);
  print_snapshot_summary(manifest);
  if (manifest.entries.length === 0) {
    logger.info('No events in this snapshot.');
    return;
  }
  const reveal = options.subjects === true;
  print_snapshot_entry_lines(
    manifest.entries.map((entry) => event_entry_line(entry, manifest, reveal)),
    options.all === true,
  );
  if (!reveal) {
    logger.info('Subjects and calendar names hidden for data protection. Use -S to reveal.');
  }
}

/** Prints which snapshot is listed and what it holds. */
function print_snapshot_summary(manifest: CalendarSnapshotManifest): void {
  logger.info(`Snapshot ${manifest.snapshot_id}, created ${manifest.created_at}`);
  logger.info(`Mailbox: ${manifest.mailbox_id}`);
  logger.info(
    `${manifest.entries.length} event(s) in ${manifest.calendars.length} calendar(s), ` +
      `${format_bytes(manifest.total_size_bytes)}\n`,
  );
}

/**
 * Prints one stored event of a snapshot, or with `--json` the stored record as the use case returns
 * it. Reads storage only; a missing snapshot or event rejects with `NotFoundError` (exit 7).
 */
export async function execute_calendar_read(
  container: Container,
  options: CalendarReadCommandOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const json = options.json === true;
  const stored = await run_with_json_logging(json, async () => {
    const mailbox = await resolve_stored_owner(container, tenant_id, options.mailbox);
    const catalog = container.get<CalendarCatalogUseCase>(CALENDAR_CATALOG_USE_CASE_TOKEN);
    return catalog.read_event(tenant_id, mailbox.object_id, options.snapshot, options.event);
  });

  if (json) {
    print_json(stored);
    return;
  }
  await render_static_view(<Banner title={banner_title('calendar', 'Read')} />);
  await print_stored_event(stored);
}
