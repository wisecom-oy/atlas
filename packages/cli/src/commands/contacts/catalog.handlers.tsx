import type { Container } from 'inversify';
import { logger } from '@wisecom/atlas-core';
import type { ContactsCatalogUseCase, ContactsSnapshotManifest } from '@wisecom/atlas-types';
import { CONTACTS_CATALOG_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { format_bytes } from '@/command-formatters';
import type { ContactsTenantOptions } from '@/commands/contacts/command.handlers';
import { contact_entry_line, print_stored_contact } from '@/commands/contacts/stored-contact.view';
import { resolve_tenant_id } from '@/commands/onedrive/command.handlers';
import { print_json, run_with_json_logging } from '@/commands/shared/json-output';
import { resolve_stored_owner } from '@/commands/shared/owner-resolution';
import { print_snapshot_entry_lines } from '@/commands/shared/snapshot-entry-lines';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { render_static_view } from '@/ui/render';

export interface ContactsListEntriesOptions extends ContactsTenantOptions {
  mailbox: string;
  snapshot: string;
  all?: boolean;
  names?: boolean;
}

export interface ContactsReadCommandOptions extends ContactsTenantOptions {
  mailbox: string;
  snapshot: string;
  contact: string;
  json?: boolean;
}

/**
 * Lists the contacts of one snapshot, each with the ID `restore --contact` and `read --contact`
 * take. Reads that snapshot's manifest from storage only.
 */
export async function execute_contacts_list_entries(
  container: Container,
  options: ContactsListEntriesOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const mailbox = await resolve_stored_owner(container, tenant_id, options.mailbox);
  const catalog = container.get<ContactsCatalogUseCase>(CONTACTS_CATALOG_USE_CASE_TOKEN);
  const manifest = await catalog.get_contacts_snapshot(
    tenant_id,
    mailbox.object_id,
    options.snapshot,
  );

  await render_static_view(<Banner title={banner_title('contacts', 'Snapshot')} />);
  print_snapshot_summary(manifest);
  if (manifest.entries.length === 0) {
    logger.info('No contacts in this snapshot.');
    return;
  }
  const reveal = options.names === true;
  print_snapshot_entry_lines(
    manifest.entries.map((entry) => contact_entry_line(entry, manifest, reveal)),
    options.all === true,
  );
  if (!reveal) {
    logger.info('Names and folder paths hidden for data protection. Use -N to reveal.');
  }
}

/** Prints which snapshot is listed and what it holds. */
function print_snapshot_summary(manifest: ContactsSnapshotManifest): void {
  logger.info(`Snapshot ${manifest.snapshot_id}, created ${manifest.created_at}`);
  logger.info(`Mailbox: ${manifest.mailbox_id}`);
  logger.info(
    `${manifest.entries.length} contact(s) in ${manifest.folders.length} folder(s), ` +
      `${format_bytes(manifest.total_size_bytes)}\n`,
  );
}

/**
 * Prints one stored contact of a snapshot, or with `--json` the stored record as the use case
 * returns it. Reads storage only; a missing snapshot or contact rejects with `NotFoundError` (exit 7).
 */
export async function execute_contacts_read(
  container: Container,
  options: ContactsReadCommandOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const json = options.json === true;
  const stored = await run_with_json_logging(json, async () => {
    const mailbox = await resolve_stored_owner(container, tenant_id, options.mailbox);
    const catalog = container.get<ContactsCatalogUseCase>(CONTACTS_CATALOG_USE_CASE_TOKEN);
    return catalog.read_contact(tenant_id, mailbox.object_id, options.snapshot, options.contact);
  });

  if (json) {
    print_json(stored);
    return;
  }
  await render_static_view(<Banner title={banner_title('contacts', 'Read')} />);
  await print_stored_contact(stored);
}
