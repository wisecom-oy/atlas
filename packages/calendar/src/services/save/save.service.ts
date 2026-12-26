import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import type { ArchiveTarget } from '@wisecom/atlas-core/services/shared/save-archive/file-save-zip-writer';
import {
  write_item_save_archive,
  type ArchiveEntrySink,
  type ItemSaveVisit,
} from '@wisecom/atlas-core/services/shared/save-archive/item-save-archive';
import {
  begin_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import {
  resolve_save_target,
  settle_empty_save_target,
  settle_failed_save_target,
} from '@wisecom/atlas-core/services/shared/save-archive/save-archive-target';
import { inject, injectable } from 'inversify';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  NotFoundError,
  TENANT_CONTEXT_FACTORY_TOKEN,
  type CalendarEventEntry,
  type CalendarManifestRepository,
  type CalendarSaveOptions,
  type CalendarSaveResult,
  type CalendarSaveUseCase,
  type CalendarSnapshotManifest,
  type TenantContext,
  type TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  calendar_directory,
  calendar_index_document,
} from '@/services/save/calendar-archive-layout';
import {
  empty_calendar_tally,
  event_label,
  export_event,
  type CalendarExportTally,
} from '@/services/save/event-export';
import {
  build_calendar_document,
  empty_calendar_file,
  type CalendarFileContent,
} from '@/services/save/ical-calendar';

/** One calendar's archive folder and the `.ics` content collected for it. */
interface CalendarOutput {
  readonly directory: string;
  readonly file: CalendarFileContent;
}

/** Saves one calendar snapshot as a zip of iCalendar files. Reads storage only; never calls Graph. */
@injectable()
export class CalendarSaveService implements CalendarSaveUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: CalendarManifestRepository,
  ) {}

  /** Writes every event of the snapshot to the output zip and reports what was saved. */
  async save_snapshot(
    tenant_id: string,
    mailbox_id: string,
    options: CalendarSaveOptions,
  ): Promise<CalendarSaveResult> {
    const mailbox = normalize_owner_id(mailbox_id);
    // Resolved before anything else so a failure below can still settle the target.
    const { target, output_path } = resolve_save_target(options, () =>
      default_output_path(options.snapshot_id),
    );
    try {
      if (begin_operation_progress(options, 'save', 'calendar')) {
        finish_operation_progress(options, 'save', 'calendar', 0, 0);
        await settle_empty_save_target(target, true);
        return interrupted_before_start(options.snapshot_id, options.output_path ?? '');
      }
      const ctx = await this._tenant_factory.create_readonly(tenant_id);
      try {
        return await this.save_with_context(ctx, mailbox, target, output_path, options);
      } finally {
        ctx.destroy();
      }
    } catch (err) {
      settle_failed_save_target(target);
      throw err;
    }
  }

  private async save_with_context(
    ctx: TenantContext,
    mailbox_id: string,
    target: ArchiveTarget,
    output_path: string,
    options: CalendarSaveOptions,
  ): Promise<CalendarSaveResult> {
    const manifest = await this._manifests.find_by_snapshot(ctx, mailbox_id, options.snapshot_id);
    if (manifest === undefined) {
      throw new NotFoundError(
        `Calendar snapshot ${options.snapshot_id} not found for mailbox ${mailbox_id}`,
      );
    }
    const outputs = calendar_outputs(manifest);
    const tally = empty_calendar_tally();
    const dtstamp_ms = snapshot_time(manifest);
    const outcome = await write_item_save_archive({
      workload: 'calendar',
      target,
      output_path,
      output_mode: options.output_mode,
      control: options,
      items: entries_in_calendar_order(manifest),
      describe: (entry) => event_label(entry),
      export_item: (entry, write) => {
        const output = output_of(outputs, entry);
        return export_event(
          { ctx, directory: output.directory, file: output.file, tally, write, dtstamp_ms },
          entry,
        );
      },
      write_index: (write, visit) => write_index_entries(write, visit, manifest, outputs, tally),
    });
    return {
      snapshot_id: manifest.snapshot_id,
      calendars_saved: outputs.size,
      events_saved: tally.saved.length,
      attachments_saved: tally.attachments_saved,
      warnings: tally.saved.flatMap(({ entry, not_expressed }) =>
        not_expressed.map((problem) => `${event_label(entry)}: ${problem}`),
      ),
      errors: report_lines(tally),
      output_path,
      total_bytes: outcome.total_bytes,
      interrupted: outcome.interrupted,
    };
  }
}

/** Writes each calendar's `.ics`, then `calendar.json`. */
async function write_index_entries(
  write: ArchiveEntrySink,
  visit: ItemSaveVisit,
  manifest: CalendarSnapshotManifest,
  outputs: ReadonlyMap<string, CalendarOutput>,
  tally: CalendarExportTally,
): Promise<void> {
  const reference_year = new Date(snapshot_time(manifest)).getUTCFullYear();
  for (const { directory, file } of outputs.values()) {
    await write(
      `${directory}/calendar.ics`,
      Buffer.from(build_calendar_document(file, reference_year), 'utf8'),
    );
  }
  const directories = new Map(
    [...outputs.entries()].map(([calendar_id, output]) => [calendar_id, output.directory]),
  );
  const index = calendar_index_document({
    manifest,
    directories,
    saved: tally.saved,
    left_out: tally.left_out,
    visit,
  });
  await write('calendar.json', Buffer.from(index, 'utf8'));
}

/** Every calendar the snapshot lists, plus any an event names that the manifest does not. */
function calendar_outputs(manifest: CalendarSnapshotManifest): Map<string, CalendarOutput> {
  const outputs = new Map<string, CalendarOutput>();
  for (const calendar of manifest.calendars) {
    outputs.set(calendar.calendar_id, {
      directory: calendar_directory(calendar, calendar.calendar_id),
      file: empty_calendar_file(calendar.display_name),
    });
  }
  for (const entry of manifest.entries) {
    if (outputs.has(entry.calendar_id)) continue;
    outputs.set(entry.calendar_id, {
      directory: calendar_directory(undefined, entry.calendar_id),
      file: empty_calendar_file('Calendar'),
    });
  }
  return outputs;
}

function output_of(
  outputs: ReadonlyMap<string, CalendarOutput>,
  entry: CalendarEventEntry,
): CalendarOutput {
  const output = outputs.get(entry.calendar_id);
  // calendar_outputs adds a folder for every calendar an entry names.
  if (output === undefined) throw new Error(`No archive folder for calendar ${entry.calendar_id}`);
  return output;
}

/** Events grouped by calendar in the manifest's order, then by start. */
function entries_in_calendar_order(manifest: CalendarSnapshotManifest): CalendarEventEntry[] {
  const calendar_rank = new Map(
    manifest.calendars.map((calendar, index) => [calendar.calendar_id, index]),
  );
  const rank = (entry: CalendarEventEntry): number =>
    calendar_rank.get(entry.calendar_id) ?? manifest.calendars.length;
  return [...manifest.entries].sort(
    (a, b) => rank(a) - rank(b) || (a.start_at ?? '').localeCompare(b.start_at ?? ''),
  );
}

/** When the snapshot was taken, or now when its timestamp does not parse. */
function snapshot_time(manifest: CalendarSnapshotManifest): number {
  const created = Date.parse(manifest.created_at);
  return Number.isNaN(created) ? Date.now() : created;
}

/** One line per object the archive lacks. */
function report_lines(tally: CalendarExportTally): string[] {
  return tally.left_out.map(({ entry, object, attachment, reason }) =>
    object === 'event'
      ? `${event_label(entry)}: left out, ${reason}`
      : `${event_label(entry)}: attachment "${attachment?.name ?? ''}" left out, ${reason}`,
  );
}

function interrupted_before_start(snapshot_id: string, output_path: string): CalendarSaveResult {
  return {
    snapshot_id,
    calendars_saved: 0,
    events_saved: 0,
    attachments_saved: 0,
    warnings: [],
    errors: [],
    output_path,
    total_bytes: 0,
    interrupted: true,
  };
}

function default_output_path(snapshot_id: string): string {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `calendar-${snapshot_id}-${ts}.zip`;
}
