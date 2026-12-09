import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  CATALOG_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  UnreadableObjectsError,
  type Manifest,
  type ManifestEntry,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { execute_outlook_list } from '@/commands/outlook/catalog.handlers';

let catalog: {
  list_mailboxes: ReturnType<typeof vi.fn>;
  list_snapshots: ReturnType<typeof vi.fn>;
  list_snapshot_summaries: ReturnType<typeof vi.fn>;
  get_snapshot_detail: ReturnType<typeof vi.fn>;
  read_message: ReturnType<typeof vi.fn>;
};
let resolve_user: ReturnType<typeof vi.fn>;
let container: Container;
let stdout: CapturedStdout;
let console_lines: string[];

function entry(index: number, overrides: Partial<ManifestEntry> = {}): ManifestEntry {
  return {
    object_id: `message-${index}`,
    storage_key: `content/${index}`,
    checksum: 'sha256',
    size_bytes: 100,
    subject: `Subject ${index}`,
    ...overrides,
  };
}

function manifest(entries: ManifestEntry[]): Manifest {
  return {
    id: 'manifest-1',
    tenant_id: 'tenant-1',
    owner_id: 'owner-1',
    snapshot_id: 'snap-1',
    created_at: new Date('2026-05-01T08:00:00Z'),
    total_objects: entries.length,
    total_size_bytes: 4096,
    delta_links: {},
    entries,
  };
}

beforeEach(() => {
  catalog = {
    list_mailboxes: vi.fn().mockResolvedValue([]),
    list_snapshots: vi.fn().mockResolvedValue([]),
    list_snapshot_summaries: vi.fn().mockResolvedValue([]),
    get_snapshot_detail: vi.fn().mockResolvedValue(undefined),
    read_message: vi.fn().mockResolvedValue(undefined),
  };
  resolve_user = vi.fn().mockResolvedValue({
    object_id: 'owner-1',
    email: 'user@example.com',
    display_name: 'Example User',
  });
  container = new Container();
  container.bind(CATALOG_USE_CASE_TOKEN).toConstantValue(catalog);
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container
    .bind(USER_IDENTITY_RESOLVER_TOKEN)
    .toConstantValue({ resolve_user, resolve_by_object_id: vi.fn() });
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('execute_outlook_list without a scope', () => {
  it('tabulates every backed-up mailbox with its type and last backup date', async () => {
    catalog.list_mailboxes.mockResolvedValue([
      {
        owner_id: 'owner-1',
        owner_email: 'user@example.com',
        mailbox_purpose: 'shared',
        snapshot_count: 2,
        total_objects: 40,
        total_size_bytes: 2048,
        last_backup_at: new Date('2026-05-02T10:00:00Z'),
      },
      {
        owner_id: 'owner-2',
        snapshot_count: 1,
        total_objects: 3,
        total_size_bytes: 10,
        last_backup_at: new Date('2026-04-01T10:00:00Z'),
      },
    ]);

    await execute_outlook_list(container, { tenant: 'tenant-2' });

    expect(catalog.list_mailboxes).toHaveBeenCalledWith('tenant-2');
    expect(console_lines.join('\n')).toContain('2 backed-up mailbox(es)');
    const text = stdout.text();
    expect(text).toContain('Tenant: tenant-2');
    expect(text).toContain('user@example.com');
    expect(text).toContain('shared');
    expect(text).toContain('2026-05-02');
    expect(text).toContain('owner-2');
  });

  it('warns when there are no backed-up mailboxes', async () => {
    await execute_outlook_list(container, {});

    expect(catalog.list_mailboxes).toHaveBeenCalledWith('tenant-1');
    expect(console_lines.join('\n')).toContain('No backed-up mailboxes found');
  });

  it('lists the readable mailboxes and exits 9 when some manifests could not be read', async () => {
    catalog.list_mailboxes.mockRejectedValue(
      new UnreadableObjectsError('Unreadable manifests', ['manifests/owner-3/x'], {
        partial_result: [
          {
            owner_id: 'owner-1',
            snapshot_count: 1,
            total_objects: 1,
            total_size_bytes: 1,
            last_backup_at: new Date('2026-05-02T10:00:00Z'),
          },
        ],
      }),
    );

    await execute_outlook_list(container, {});

    expect(console_lines.join('\n')).toContain('Unreadable stored object: manifests/owner-3/x');
    expect(stdout.text()).toContain('owner-1');
    expect(process.exitCode).toBe(9);
  });
});

describe('execute_outlook_list -m', () => {
  it('resolves the mailbox and tabulates its snapshots', async () => {
    catalog.list_snapshot_summaries.mockResolvedValue([
      {
        snapshot_id: 'snap-9',
        created_at: new Date('2026-05-03T04:05:06Z'),
        manifest_key: 'manifests/owner-1/snap-9',
        entry_count: 5,
        total_size_bytes: 1024,
        owner_id: 'owner-1',
        total_objects: 5,
        removed_count: 0,
        object_count: 5,
      },
    ]);

    await execute_outlook_list(container, { mailbox: 'user@example.com' });

    expect(catalog.list_snapshot_summaries).toHaveBeenCalledWith('tenant-1', 'owner-1');
    expect(console_lines.join('\n')).toContain('1 snapshot(s) for user@example.com');
    const text = stdout.text();
    expect(text).toContain('snap-9');
    expect(text).toContain('2026-05-03 04:05:06');
  });

  it('warns when the mailbox has no snapshots', async () => {
    await execute_outlook_list(container, { mailbox: 'owner-1' });

    expect(resolve_user).not.toHaveBeenCalled();
    expect(console_lines.join('\n')).toContain('No snapshots found for owner-1');
  });
});

describe('execute_outlook_list -s', () => {
  it('fails with exit 1 when the snapshot does not exist', async () => {
    await execute_outlook_list(container, { snapshot: 'snap-missing' });

    expect(console_lines.join('\n')).toContain('Snapshot snap-missing not found');
    expect(process.exitCode).toBe(1);
  });

  it('warns that -m is ignored when -s is also given', async () => {
    await execute_outlook_list(container, { snapshot: 'snap-1', mailbox: 'owner-1' });

    expect(console_lines.join('\n')).toContain('-s, --snapshot takes precedence');
    expect(catalog.get_snapshot_detail).toHaveBeenCalledWith('tenant-1', 'snap-1');
    expect(catalog.list_snapshot_summaries).not.toHaveBeenCalled();
  });

  it('hides subjects and caps the listing at 50 messages by default', async () => {
    const entries = Array.from({ length: 52 }, (_, i) => entry(i + 1));
    catalog.get_snapshot_detail.mockResolvedValue(manifest(entries));

    await execute_outlook_list(container, { snapshot: 'snap-1' });

    const logged = console_lines.join('\n');
    expect(logged).toContain('Mailbox: owner-1');
    expect(logged).toContain("52 message(s) captured by this snapshot's run");
    const text = stdout.text();
    expect(text).toContain('HIDDEN');
    expect(text).not.toContain('Subject 1');
    expect(text).toContain('(50 of 52 shown, use --all for full list)');
    expect(text).toContain('Subjects hidden for data protection');
    expect(text).not.toContain('Att');
  });

  it('reveals subjects with -S, shows all with --all, and counts attachments', async () => {
    const attachment = {
      attachment_id: 'att-1',
      name: 'file.bin',
      content_type: 'application/octet-stream',
      size_bytes: 900,
      storage_key: 'content/att-1',
      checksum: 'sha256',
      is_inline: false,
    };
    const { subject: _subject, ...untitled } = entry(2);
    const entries = [
      entry(1, { attachments: [attachment] }),
      untitled,
      ...Array.from({ length: 50 }, (_, i) => entry(i + 3)),
    ];
    catalog.get_snapshot_detail.mockResolvedValue(manifest(entries));

    await execute_outlook_list(container, { snapshot: 'snap-1', all: true, subjects: true });

    const text = stdout.text();
    expect(text).toContain('Subject 1');
    expect(text).toContain('(no subject)');
    expect(text).toContain('Subject 52');
    expect(text).toContain('Att');
    expect(text).toContain('1000 B');
    expect(text).not.toContain('use --all');
    expect(text).not.toContain('Subjects hidden');
  });
});
