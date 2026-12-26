import type { Command } from 'commander';
import type { Container } from 'inversify';
import {
  execute_calendar_backup,
  execute_calendar_restore,
  execute_calendar_verify,
  type CalendarBackupCommandOptions,
  type CalendarRestoreCommandOptions,
  type CalendarVerifyCommandOptions,
} from '@/commands/calendar/command.handlers';
import {
  execute_calendar_delete,
  execute_calendar_list,
  type CalendarDeleteCommandOptions,
  type CalendarListCommandOptions,
} from '@/commands/calendar/data-ops.handlers';
import {
  execute_calendar_read,
  type CalendarReadCommandOptions,
} from '@/commands/calendar/catalog.handlers';
import {
  execute_calendar_save,
  type CalendarSaveCommandOptions,
} from '@/commands/calendar/save.handlers';
import {
  execute_calendar_status,
  type CalendarStatusCommandOptions,
} from '@/commands/calendar/status.handlers';
import {
  collect_repeated_value,
  with_backup_object_lock,
  with_output,
  with_overwrite_yes,
  with_required_snapshot,
  with_snapshot,
  with_target_profile,
  with_tenant,
  with_yes,
} from '@/commands/shared/shared-options';
import {
  CALENDAR_QUARANTINE_USE_CASE_TOKEN,
  CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { register_quarantine_command } from '@/commands/shared/quarantine.command';
import { register_prune_command } from '@/commands/shared/prune.command';
import { resolve_owner } from '@/commands/shared/owner-resolution';

type ContainerFactory = () => Container;

const MAILBOX_FLAG = '-m, --mailbox <email|id>';
const MAILBOX_DESCRIPTION = 'mailbox (user email or Entra object ID)';

/** Registers `atlas calendar` command group. */
export function register_calendar_command(program: Command, get_container: ContainerFactory): void {
  const group = program
    .command('calendar')
    .description(
      'Outlook calendar backup, restore, list, read, verify, save, status, prune, and deletion commands',
    );
  register_calendar_backup(group, get_container);
  register_calendar_restore(group, get_container);
  register_calendar_list(group, get_container);
  register_calendar_read(group, get_container);
  register_calendar_verify(group, get_container);
  register_calendar_save(group, get_container);
  register_calendar_status(group, get_container);
  register_calendar_delete(group, get_container);
  register_prune_command(group, get_container, {
    workload: 'calendar',
    owner_flag: MAILBOX_FLAG,
    owner_option: 'mailbox',
    owner_noun: 'mailbox',
    token: CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    resolve_owner: async (container, tenant_id, input) =>
      (await resolve_owner(container, tenant_id, input)).object_id,
  });
  register_quarantine_command(group, get_container, {
    workload: 'calendar',
    object_noun: 'manifest',
    token: CALENDAR_QUARANTINE_USE_CASE_TOKEN,
  });
}

function register_calendar_backup(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('backup')
    .description('Back up changed calendar events for one mailbox')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option('--full', 'force full crawl ignoring saved delta state');
  with_backup_object_lock(command, 'lock the backup data this run writes for N days');
  with_tenant(command).action((options: CalendarBackupCommandOptions) =>
    execute_calendar_backup(get_container(), options),
  );
}

function register_calendar_restore(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('restore')
    .description('Restore calendar events from a snapshot without overwriting existing events')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option('-T, --target <email|id>', 'target mailbox (defaults to the source mailbox)')
    .option(
      '--event <id>',
      'restore only this event, by its event ID in the snapshot (repeatable)',
      collect_repeated_value,
    );
  with_required_snapshot(command, 'snapshot identifier to restore');
  with_target_profile(command);
  with_tenant(command).action((options: CalendarRestoreCommandOptions) =>
    execute_calendar_restore(get_container(), options),
  );
}

function register_calendar_list(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('list')
    .description('List calendar snapshots for one mailbox, or the events of one snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option('--all', 'with -s, show all events (default caps at 50)')
    .option(
      '-S, --subjects',
      'with -s, reveal event subjects and calendar names (hidden by default for data protection)',
    );
  with_snapshot(command, 'list the events of this snapshot, with the IDs --event takes');
  with_tenant(command).action((options: CalendarListCommandOptions) =>
    execute_calendar_list(get_container(), options),
  );
}

function register_calendar_read(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('read')
    .description('Decrypt and display one stored event of a snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .requiredOption('--event <id>', 'event ID from atlas calendar list -s')
    .option('--json', 'output the stored record as JSON instead of the formatted view');
  with_required_snapshot(command, 'snapshot containing the event');
  with_tenant(command).action((options: CalendarReadCommandOptions) =>
    execute_calendar_read(get_container(), options),
  );
}

function register_calendar_verify(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('verify')
    .description('Verify integrity of a calendar snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option(
      '--fast',
      'existence-only checks (no download/decrypt); catches missing objects cheaply',
    );
  with_required_snapshot(command, 'snapshot identifier to verify');
  with_tenant(command).action((options: CalendarVerifyCommandOptions) =>
    execute_calendar_verify(get_container(), options),
  );
}

function register_calendar_delete(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('delete')
    .description('Delete calendar backups for one mailbox, or a single snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION);
  with_snapshot(command, 'delete a single snapshot instead of every backup');
  with_yes(command);
  with_tenant(command).action((options: CalendarDeleteCommandOptions) =>
    execute_calendar_delete(get_container(), options),
  );
}

function register_calendar_save(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('save')
    .description(
      'Save a calendar snapshot as a zip of iCalendar files, attachments and stored JSON',
    )
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION);
  with_required_snapshot(command, 'snapshot identifier to save');
  with_output(command, 'output zip file path');
  with_overwrite_yes(command);
  with_tenant(command).action((options: CalendarSaveCommandOptions) =>
    execute_calendar_save(get_container(), options),
  );
}

function register_calendar_status(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('status')
    .description('Check if a mailbox calendar backup is up to date (delta peek, no backup runs)')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION);
  with_tenant(command).action((options: CalendarStatusCommandOptions) =>
    execute_calendar_status(get_container(), options),
  );
}
