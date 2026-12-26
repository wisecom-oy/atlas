import { Box } from 'ink';
import type { Container } from 'inversify';
import type { AtlasConfig } from '@wisecom/atlas-core';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import type { SaveUseCase, SaveResult, SaveOptions, DeletionUseCase } from '@wisecom/atlas-types';
import { SAVE_USE_CASE_TOKEN, DELETION_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core';
import { is_missing_snapshots, report_missing_snapshots } from '@/command-chain-gap';
import { report_run_outcome } from '@/command-run-outcome';
import { run_interruptible } from '@/adapters/interruptible-run';
import type { InterruptGate } from '@/adapters/interrupt-gate';
import { describe_scope_conflict, resolve_outlook_scope } from '@/commands/outlook/scope';
import { validate_message_option } from '@/commands/outlook/message-option-scope';
import {
  confirm_deletion,
  print_delete_result,
  render_delete_banner,
} from '@/commands/shared/deletion-presenter';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { confirm_output_overwrite } from '@/commands/shared/output-overwrite-guard';
import { ErrorList } from '@/ui/components/error-list';
import { KeyValueList, type KeyValueItem } from '@/ui/components/key-value-list';
import { ResultSummary, type SummaryEntry } from '@/ui/components/result-summary';
import { render_static_view } from '@/ui/render';
import { create_transfer_progress } from '@/ui/dashboards/transfer-progress-factory';
import { resolve_owner, resolve_stored_owner } from '@/commands/shared/owner-resolution';

export interface OutlookSaveOptions {
  snapshot?: string;
  tenant?: string;
  mailbox?: string;
  folder?: string;
  message?: string;
  startDate?: string;
  endDate?: string;
  output?: string;
  outputMode?: number;
  skipVerify?: boolean;
  includeRecoverableItems?: boolean;
  allowIncomplete?: boolean;
  yes?: boolean;
}

export interface OutlookDeleteOptions {
  tenant?: string;
  mailbox?: string;
  snapshot?: string;
  yes?: boolean;
}

const SAVE_INTERRUPT_MESSAGE = 'Stopping after the current message; the archive will be partial';

/** Saves backed-up emails as EML files in a compressed zip archive. */
export async function execute_outlook_save(
  container: Container,
  options: OutlookSaveOptions,
): Promise<void> {
  validate_save_options(options);

  const tenant_id = options.tenant ?? container.get<AtlasConfig>(ATLAS_CONFIG_TOKEN).tenant_id;
  const save_service = container.get<SaveUseCase>(SAVE_USE_CASE_TOKEN);

  await render_static_view(
    <Box flexDirection="column">
      <Banner title={banner_title('outlook', 'Save')} />
      <KeyValueList items={[{ label: 'Tenant', value: tenant_id }]} />
    </Box>,
  );

  const save_options = build_save_options(options);

  if (!(await confirm_output_overwrite(options.output, options.yes))) return;

  const scope = resolve_outlook_scope(options);
  const conflict = describe_scope_conflict(scope);
  if (conflict) logger.warn(conflict);

  if (scope.mode === 'snapshot') {
    return execute_snapshot_save(container, save_service, tenant_id, options, save_options);
  }

  return execute_mailbox_save(container, save_service, tenant_id, options, save_options);
}

/** Routes to the correct mail deletion scope and asks for confirmation. */
export async function execute_outlook_delete(
  container: Container,
  options: OutlookDeleteOptions,
): Promise<void> {
  const tenant_id = options.tenant ?? container.get<AtlasConfig>(ATLAS_CONFIG_TOKEN).tenant_id;
  await render_delete_banner();

  if (!options.mailbox && !options.snapshot) {
    logger.error('Specify one of: --mailbox or --snapshot. Tenant-wide purge is `atlas delete`');
    process.exitCode = 1;
    return;
  }

  const owner = options.mailbox
    ? await resolve_owner(container, tenant_id, options.mailbox)
    : undefined;
  const description = options.mailbox
    ? `This will delete all data and manifests for ${options.mailbox}`
    : `This will delete snapshot ${options.snapshot} (data objects are retained for other snapshots)`;
  if (!(await confirm_deletion(description, options.yes))) return;

  const deletion = container.get<DeletionUseCase>(DELETION_USE_CASE_TOKEN);
  const result = owner
    ? await deletion.delete_mailbox_data(tenant_id, owner.object_id)
    : await deletion.delete_snapshot(tenant_id, options.snapshot!);
  print_delete_result(result);
}

function validate_save_options(options: OutlookSaveOptions): void {
  if (!options.snapshot && !options.mailbox) {
    logger.error('Either --snapshot (-s) or --mailbox (-m) is required.');
    process.exit(1);
  }
  if ((options.startDate || options.endDate) && options.snapshot && !options.mailbox) {
    logger.error('--start-date / --end-date can only be used with --mailbox (-m).');
    process.exit(1);
  }
  validate_message_option(options);
}

function parse_date(value: string, label: string): Date {
  const d = new Date(value + 'T00:00:00Z');
  if (isNaN(d.getTime())) {
    logger.error(`Invalid ${label}: "${value}". Expected YYYY-MM-DD.`);
    process.exit(1);
  }
  return d;
}

function build_save_options(options: OutlookSaveOptions): SaveOptions {
  return {
    ...(options.folder && { folder_name: options.folder }),
    ...(options.message && { message_ref: options.message }),
    ...(options.output && { output_path: options.output }),
    ...(options.outputMode !== undefined && { output_mode: options.outputMode }),
    ...(options.skipVerify && { skip_integrity_check: true }),
    ...(options.includeRecoverableItems && { include_recoverable_items: true }),
    ...(options.allowIncomplete && { allow_incomplete: true }),
    ...(options.startDate && { start_date: parse_date(options.startDate, '--start-date') }),
    ...(options.endDate && { end_date: parse_date(options.endDate, '--end-date') }),
    create_progress: create_transfer_progress('saved'),
  };
}

async function execute_snapshot_save(
  container: Container,
  service: SaveUseCase,
  tenant_id: string,
  cli_options: OutlookSaveOptions,
  save_options: SaveOptions,
): Promise<void> {
  const items: KeyValueItem[] = [{ label: 'Snapshot', value: cli_options.snapshot! }];
  if (cli_options.folder) items.push({ label: 'Folder filter', value: cli_options.folder });
  if (cli_options.message) items.push({ label: 'Message', value: cli_options.message });
  await render_static_view(<KeyValueList items={items} />);

  const result = await run_interruptible(container, SAVE_INTERRUPT_MESSAGE, (gate) =>
    service.save_snapshot(tenant_id, cli_options.snapshot!, with_gate(save_options, gate)),
  );
  if (result !== undefined) await report_save_result(result);
}

async function execute_mailbox_save(
  container: Container,
  service: SaveUseCase,
  tenant_id: string,
  cli_options: OutlookSaveOptions,
  save_options: SaveOptions,
): Promise<void> {
  const owner = await resolve_stored_owner(container, tenant_id, cli_options.mailbox!);
  const items: KeyValueItem[] = [{ label: 'Mailbox', value: cli_options.mailbox! }];
  if (cli_options.startDate) items.push({ label: 'Start date', value: cli_options.startDate });
  if (cli_options.endDate) items.push({ label: 'End date', value: cli_options.endDate });
  if (cli_options.folder) items.push({ label: 'Folder filter', value: cli_options.folder });
  await render_static_view(<KeyValueList items={items} />);

  const result = await run_interruptible(container, SAVE_INTERRUPT_MESSAGE, (gate) =>
    service.save_mailbox(tenant_id, owner.object_id, with_gate(save_options, gate)),
  );
  if (result !== undefined) await report_save_result(result);
}

/** Hands the interrupt gate to the service; a second Ctrl+C then exits with 130 (issue #682). */
function with_gate(options: SaveOptions, gate: InterruptGate): SaveOptions {
  return { ...options, should_interrupt: gate.should_interrupt, abort_signal: gate.abort_signal };
}

async function report_save_result(result: SaveResult): Promise<void> {
  const size_mb = (result.total_bytes / (1024 * 1024)).toFixed(1);

  const clean =
    result.error_count === 0 &&
    result.integrity_failures.length === 0 &&
    !result.interrupted &&
    !is_missing_snapshots(result);
  if (clean) {
    const entries: SummaryEntry[] = [
      { label: 'messages saved', value: result.saved_count, color: 'green' },
    ];
    if (result.attachment_count > 0) {
      entries.push({ label: 'attachments', value: result.attachment_count, color: 'cyan' });
    }
    await render_static_view(
      <ResultSummary entries={entries} suffix={`${size_mb} MB → ${result.output_path}`} />,
    );
    return;
  }

  logger.warn(`Saved ${result.saved_count} messages to ${result.output_path} (${size_mb} MB)`);
  if (result.errors.length > 0) {
    await render_static_view(<ErrorList errors={result.errors} />);
  }
  // Same reporter the OneDrive and SharePoint handlers use, so an incomplete
  // export exits 2 rather than 1, and an archive whose only defect is a checksum
  // mismatch stops reporting success.
  report_run_outcome(
    {
      errors: result.errors,
      warnings: [],
      interrupted: result.interrupted,
      integrity_failures: result.integrity_failures,
    },
    'message',
  );
  report_missing_snapshots(result);
}
