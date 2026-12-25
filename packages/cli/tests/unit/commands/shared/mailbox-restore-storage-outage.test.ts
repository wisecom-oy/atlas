import { createHash } from 'node:crypto';
import { Command } from 'commander';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { bind_calendar } from '@wisecom/atlas-calendar';
import { bind_contacts } from '@wisecom/atlas-contacts';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { bind_outlook } from '@wisecom/atlas-outlook';
import {
  CALENDAR_CONNECTOR_TOKEN,
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  CONTACTS_CONNECTOR_TOKEN,
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  RESTORE_CONNECTOR_TOKEN,
  StorageUnavailableError,
  TENANT_CONTEXT_FACTORY_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { outlook_stub_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';
import { register_outlook_command } from '@/commands/outlook/outlook.command';
import { handle_fatal_error } from '@/fatal-error';

/** Issue #1230: a storage failure during a mailbox restore exits with its own code. */

const OWNER_ID = '22222222-2222-2222-2222-222222222222';
const PART_KEY = 'part/of-the-item';
const ITEM = Buffer.from(JSON.stringify({ id: 'item-1', subject: 'Example', type: 'occurrence' }));

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
const REFUSED = Object.assign(new Error('Access Denied'), {
  name: 'AccessDenied',
  $metadata: { httpStatusCode: 403 },
});

/** The stored item, as every manifest records it. */
const STORED = {
  storage_key: 'data/item-1',
  checksum: createHash('sha256').update(ITEM).digest('hex'),
  size_bytes: ITEM.length,
};
const ATTACHMENT = {
  attachment_id: 'part-1',
  name: 'report.pdf',
  content_type: 'application/pdf',
  is_inline: false,
  storage_key: PART_KEY,
  checksum: 'abc',
  size_bytes: 10,
};

function snapshot(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    snapshot_id: 'snap-1',
    owner_id: OWNER_ID,
    mailbox_id: OWNER_ID,
    created_at: new Date('2026-03-01T00:00:00Z'),
    ...fields,
  };
}

interface RestoreCase {
  readonly name: string;
  readonly item: string;
  readonly register: (program: Command, get_container: () => Container) => void;
  readonly bind: (container: Container, create: () => Promise<string>) => void;
  readonly argv: string[];
}

const CASES: RestoreCase[] = [
  {
    name: 'outlook restore',
    item: 'message',
    register: register_outlook_command,
    bind: (container, create): void => {
      bind_outlook(container);
      const manifest = snapshot({
        entries: [
          { ...STORED, object_id: 'item-1', folder_id: 'inbox', attachments: [ATTACHMENT] },
        ],
        folders: [{ folder_id: 'inbox', display_name: 'Inbox', folder_path: 'Inbox' }],
      });
      container.rebind(MANIFEST_REPOSITORY_TOKEN).toConstantValue({
        find_by_snapshot: async () => manifest,
        list_by_owner: async () => [manifest],
        ...outlook_stub_chain_reads(),
      });
      container.rebind(MAILBOX_CONNECTOR_TOKEN).toConstantValue({
        mailbox_exists: async () => true,
        list_mail_folders: async () => [],
      });
      container.rebind(RESTORE_CONNECTOR_TOKEN).toConstantValue({
        create_mail_folder: async (_mailbox: unknown, display_name: string) => ({
          folder_id: display_name,
          display_name,
        }),
        create_message: create,
      });
    },
    argv: ['outlook', 'restore', '-s', 'snap-1'],
  },
  {
    name: 'calendar restore',
    item: 'event',
    register: register_calendar_command,
    bind: (container, create): void => {
      bind_calendar(container);
      container.rebind(CALENDAR_MANIFEST_REPOSITORY_TOKEN).toConstantValue({
        find_by_snapshot: async () =>
          snapshot({
            calendars: [{ calendar_id: 'cal-1', display_name: 'Calendar', is_default: true }],
            entries: [
              { ...STORED, event_id: 'item-1', calendar_id: 'cal-1', attachments: [ATTACHMENT] },
            ],
          }),
      });
      container.rebind(CALENDAR_CONNECTOR_TOKEN).toConstantValue({
        list_calendars: async () => [
          { id: 'cal-1', display_name: 'Calendar', is_default: true, can_edit: true },
        ],
        list_calendar_events: async () => [],
        create_event: create,
      });
    },
    argv: ['calendar', 'restore', '-m', OWNER_ID, '-s', 'snap-1'],
  },
  {
    name: 'contacts restore',
    item: 'contact',
    register: register_contacts_command,
    bind: (container, create): void => {
      bind_contacts(container);
      container.rebind(CONTACTS_MANIFEST_REPOSITORY_TOKEN).toConstantValue({
        find_by_snapshot: async () =>
          snapshot({
            folders: [{ folder_id: 'f-1', display_name: 'Contacts', path: [] }],
            entries: [
              {
                ...STORED,
                contact_id: 'item-1',
                folder_id: 'f-1',
                photo_storage_key: PART_KEY,
                photo_checksum: 'abc',
              },
            ],
          }),
      });
      container.rebind(CONTACTS_CONNECTOR_TOKEN).toConstantValue({
        list_contact_folders: async () => [{ id: 'f-1', display_name: 'Contacts', path: [] }],
        list_folder_contacts: async () => [],
        create_contact: create,
      });
    },
    argv: ['contacts', 'restore', '-m', OWNER_ID, '-s', 'snap-1'],
  },
];

let printed: string[];
let created: number;

beforeEach(() => {
  printed = [];
  created = 0;
  process.exitCode = undefined;
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      printed.push(args.join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

/** Runs the real restore service over storage that fails the read of `failing_key`. */
async function run(restore: RestoreCase, failing_key: string, failure: Error): Promise<string> {
  const container = new Container();
  const ctx = {
    storage: {
      get: async (key: string): Promise<Buffer> => {
        if (key === failing_key) throw failure;
        return ITEM;
      },
    },
    decrypt: (data: Buffer): Buffer => data,
    create_content_hmac: stub_tenant_create_content_hmac,
    destroy: (): void => undefined,
  };
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container
    .bind(TENANT_CONTEXT_FACTORY_TOKEN)
    .toConstantValue({ create_readonly: async () => ctx });
  container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
  const resolve = async (_tenant: string, id: string): Promise<Record<string, string>> => ({
    object_id: id,
    user_principal_name: id,
  });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve, resolve_user: resolve });
  restore.bind(container, async () => `new-${++created}`);

  const program = new Command().exitOverride();
  restore.register(program, () => container);
  await program.parseAsync(restore.argv, { from: 'user' }).catch(handle_fatal_error);
  return printed.join('\n');
}

describe.each(CASES)('$name when storage fails (issue #1230)', (restore) => {
  it.each([
    ['the item', STORED.storage_key],
    ['its attachment or photo', PART_KEY],
  ])('exits 3 when storage stops answering for %s', async (_what, key) => {
    const output = await run(restore, key, UNREACHABLE);

    expect(output).toContain(`restore stopped after 0 ${restore.item}(s) restored`);
    expect(output).toContain('Atlas code: ATLAS_STORAGE_UNAVAILABLE');
    expect(process.exitCode).toBe(3);
    expect(created).toBe(0);
  });

  it('exits 4 when storage refuses the read, and names no Graph permission', async () => {
    const output = await run(restore, PART_KEY, REFUSED);

    expect(output).toContain('Access Denied');
    expect(output).not.toMatch(/ReadWrite|Microsoft Graph/);
    expect(process.exitCode).toBe(4);
    expect(created).toBe(0);
  });
});
