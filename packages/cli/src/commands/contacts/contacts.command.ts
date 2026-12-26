import type { Command } from 'commander';
import type { Container } from 'inversify';
import {
  execute_contacts_backup,
  execute_contacts_restore,
  execute_contacts_verify,
  type ContactsBackupCommandOptions,
  type ContactsRestoreCommandOptions,
  type ContactsVerifyCommandOptions,
} from '@/commands/contacts/command.handlers';
import {
  execute_contacts_delete,
  execute_contacts_list,
  type ContactsDeleteCommandOptions,
  type ContactsListCommandOptions,
} from '@/commands/contacts/data-ops.handlers';
import {
  execute_contacts_read,
  type ContactsReadCommandOptions,
} from '@/commands/contacts/catalog.handlers';
import {
  execute_contacts_save,
  type ContactsSaveCommandOptions,
} from '@/commands/contacts/save.handlers';
import {
  execute_contacts_status,
  type ContactsStatusCommandOptions,
} from '@/commands/contacts/status.handlers';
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
  CONTACTS_QUARANTINE_USE_CASE_TOKEN,
  CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { register_quarantine_command } from '@/commands/shared/quarantine.command';
import { register_prune_command } from '@/commands/shared/prune.command';
import { resolve_owner } from '@/commands/shared/owner-resolution';

type ContainerFactory = () => Container;

const MAILBOX_FLAG = '-m, --mailbox <email|id>';
const MAILBOX_DESCRIPTION = 'mailbox (user email or Entra object ID)';

/** Registers `atlas contacts` command group. */
export function register_contacts_command(program: Command, get_container: ContainerFactory): void {
  const group = program
    .command('contacts')
    .description(
      'Personal Outlook contacts backup, restore, list, read, verify, save, status, and deletion commands',
    );
  register_contacts_backup(group, get_container);
  register_contacts_restore(group, get_container);
  register_contacts_list(group, get_container);
  register_contacts_read(group, get_container);
  register_contacts_verify(group, get_container);
  register_contacts_save(group, get_container);
  register_contacts_status(group, get_container);
  register_contacts_delete(group, get_container);
  register_prune_command(group, get_container, {
    workload: 'contacts',
    owner_flag: MAILBOX_FLAG,
    owner_option: 'mailbox',
    owner_noun: 'mailbox',
    token: CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
    resolve_owner: async (container, tenant_id, input) =>
      (await resolve_owner(container, tenant_id, input)).object_id,
  });
  register_quarantine_command(group, get_container, {
    workload: 'contacts',
    object_noun: 'manifest',
    token: CONTACTS_QUARANTINE_USE_CASE_TOKEN,
  });
}

function register_contacts_backup(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('backup')
    .description('Back up changed personal contacts for one mailbox')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option('--full', 'force full crawl ignoring saved delta state');
  with_backup_object_lock(command, 'lock the backup data this run writes for N days');
  with_tenant(command).action((options: ContactsBackupCommandOptions) =>
    execute_contacts_backup(get_container(), options),
  );
}

function register_contacts_restore(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('restore')
    .description('Restore contacts from a snapshot without overwriting existing contacts')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option('-T, --target <email|id>', 'target mailbox (defaults to the source mailbox)')
    .option(
      '--contact <id>',
      'restore only this contact, by its contact ID in the snapshot (repeatable)',
      collect_repeated_value,
    );
  with_required_snapshot(command, 'snapshot identifier to restore');
  with_target_profile(command);
  with_tenant(command).action((options: ContactsRestoreCommandOptions) =>
    execute_contacts_restore(get_container(), options),
  );
}

function register_contacts_list(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('list')
    .description('List contacts snapshots for one mailbox, or the contacts of one snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option('--all', 'with -s, show all contacts (default caps at 50)')
    .option(
      '-N, --names',
      'with -s, reveal contact names and folder paths (hidden by default for data protection)',
    );
  with_snapshot(command, 'list the contacts of this snapshot, with the IDs --contact takes');
  with_tenant(command).action((options: ContactsListCommandOptions) =>
    execute_contacts_list(get_container(), options),
  );
}

function register_contacts_read(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('read')
    .description('Decrypt and display one stored contact of a snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .requiredOption('--contact <id>', 'contact ID from atlas contacts list -s')
    .option('--json', 'output the stored record as JSON instead of the formatted view');
  with_required_snapshot(command, 'snapshot containing the contact');
  with_tenant(command).action((options: ContactsReadCommandOptions) =>
    execute_contacts_read(get_container(), options),
  );
}

function register_contacts_verify(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('verify')
    .description('Verify integrity of a contacts snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION)
    .option(
      '--fast',
      'existence-only checks (no download/decrypt); catches missing objects cheaply',
    );
  with_required_snapshot(command, 'snapshot identifier to verify');
  with_tenant(command).action((options: ContactsVerifyCommandOptions) =>
    execute_contacts_verify(get_container(), options),
  );
}

function register_contacts_delete(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('delete')
    .description('Delete contacts backups for one mailbox, or a single snapshot')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION);
  with_snapshot(command, 'delete a single snapshot instead of every backup');
  with_yes(command);
  with_tenant(command).action((options: ContactsDeleteCommandOptions) =>
    execute_contacts_delete(get_container(), options),
  );
}

function register_contacts_save(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('save')
    .description('Save a contacts snapshot as a zip of vCards, photos and stored JSON')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION);
  with_required_snapshot(command, 'snapshot identifier to save');
  with_output(command, 'output zip file path');
  with_overwrite_yes(command);
  with_tenant(command).action((options: ContactsSaveCommandOptions) =>
    execute_contacts_save(get_container(), options),
  );
}

function register_contacts_status(group: Command, get_container: ContainerFactory): void {
  const command = group
    .command('status')
    .description('Check if a mailbox contacts backup is up to date (delta peek, no backup runs)')
    .requiredOption(MAILBOX_FLAG, MAILBOX_DESCRIPTION);
  with_tenant(command).action((options: ContactsStatusCommandOptions) =>
    execute_contacts_status(get_container(), options),
  );
}
