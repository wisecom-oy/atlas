import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  ONEDRIVE_CATALOG_USE_CASE_TOKEN,
  SHAREPOINT_CATALOG_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  UnreadableObjectsError,
  type OneDriveFileVersionRecord,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';

const SITE_ID = '00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';

/** The listing calls of one workload, under the names both catalogs share after the prefix. */
interface CatalogCalls {
  snapshots: ReturnType<typeof vi.fn>;
  versions: ReturnType<typeof vi.fn>;
  permissions: ReturnType<typeof vi.fn>;
}

interface Workload {
  name: 'onedrive' | 'sharepoint';
  scope: [flag: string, value: string];
  owner_id: string;
}

const WORKLOADS: Workload[] = [
  { name: 'onedrive', scope: ['-o', 'user@example.com'], owner_id: 'owner-1' },
  { name: 'sharepoint', scope: ['--site', SITE_ID], owner_id: SITE_ID },
];

let calls: CatalogCalls;
let stdout: CapturedStdout;
let console_lines: string[];

function version(overrides: Partial<OneDriveFileVersionRecord> = {}): OneDriveFileVersionRecord {
  return {
    snapshot_id: 'snap-1',
    backup_at: '2026-05-01T00:00:00Z',
    drive_id: 'drive-1',
    file_name: 'a.txt',
    parent_path: '/D',
    version_id: '3.0',
    size_bytes: 2048,
    last_modified_at: '2026-04-30T12:00:00Z',
    change_type: 'updated',
    ...overrides,
  };
}

function run(workload: Workload, subcommand: string, ...args: string[]): Promise<Command> {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve_user: vi.fn().mockResolvedValue({
      object_id: 'owner-1',
      email: 'user@example.com',
      display_name: 'Example User',
    }),
    resolve_by_object_id: vi.fn(),
  });
  container.bind(SHAREPOINT_CONNECTOR_TOKEN).toConstantValue({ resolve_site: vi.fn() });
  container.bind(ONEDRIVE_CATALOG_USE_CASE_TOKEN).toConstantValue({
    list_onedrive_snapshot_summaries: calls.snapshots,
    list_onedrive_file_versions: calls.versions,
    list_onedrive_permissions: calls.permissions,
  });
  container.bind(SHAREPOINT_CATALOG_USE_CASE_TOKEN).toConstantValue({
    list_sharepoint_snapshot_summaries: calls.snapshots,
    list_sharepoint_file_versions: calls.versions,
    list_sharepoint_permissions: calls.permissions,
  });
  const program = new Command().exitOverride();
  if (workload.name === 'onedrive') register_onedrive_command(program, () => container);
  else register_sharepoint_command(program, () => container);
  return program.parseAsync([workload.name, subcommand, ...workload.scope, ...args], {
    from: 'user',
  });
}

beforeEach(() => {
  calls = {
    snapshots: vi.fn().mockResolvedValue([]),
    versions: vi.fn().mockResolvedValue([]),
    permissions: vi.fn().mockResolvedValue({ snapshot_id: 'snap-1', items: [], folder_colors: [] }),
  };
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe.each(WORKLOADS)('atlas $name list-snapshots', (workload) => {
  it('tabulates the snapshots of the resolved owner', async () => {
    calls.snapshots.mockResolvedValue([
      {
        snapshot_id: 'snap-7',
        created_at: new Date('2026-05-01T08:00:00Z'),
        manifest_key: 'k',
        entry_count: 12,
        total_size_bytes: 100,
        owner_id: 'owner-1',
        site_id: SITE_ID,
        total_files: 12,
      },
    ]);

    await run(workload, 'list-snapshots');

    expect(calls.snapshots).toHaveBeenCalledWith('tenant-1', workload.owner_id);
    const text = stdout.text();
    expect(text).toContain('Snapshots');
    expect(text).toContain('snap-7');
    expect(text).toContain('2026-05-01T08:00:00.000Z');
  });

  it('says there are no snapshots for an owner without any', async () => {
    await run(workload, 'list-snapshots', '-t', 'tenant-2');

    expect(calls.snapshots).toHaveBeenCalledWith('tenant-2', workload.owner_id);
    expect(console_lines.join('\n')).toMatch(/No (OneDrive|SharePoint) snapshots found\./);
  });

  it('lists what it could read and exits 9 when a summary index is unreadable', async () => {
    calls.snapshots.mockRejectedValue(
      new UnreadableObjectsError('Unreadable index', [`${workload.name}/index-1`], {
        partial_result: [],
      }),
    );

    await run(workload, 'list-snapshots');

    expect(console_lines.join('\n')).toContain(
      `Unreadable stored object: ${workload.name}/index-1`,
    );
    expect(process.exitCode).toBe(9);
  });
});

describe.each(WORKLOADS)('atlas $name list-versions', (workload) => {
  it('passes the file reference and prints each version with its id and full path', async () => {
    const { version_id: _id, last_modified_at: _modified, ...current } = version();
    calls.versions.mockResolvedValue([version(), { ...current, change_type: 'created' }]);

    await run(workload, 'list-versions', '-f', '/Documents/report.docx');

    expect(calls.versions).toHaveBeenCalledWith(
      'tenant-1',
      workload.owner_id,
      '/Documents/report.docx',
    );
    const text = stdout.text();
    expect(text).toContain('File Versions');
    expect(text).toContain('3.0');
    expect(text).toContain('(current)');
    expect(text).toContain('/D/a.txt');
    expect(text).toContain('2.0 KB');
  });

  it('says so when the file has no stored versions', async () => {
    await run(workload, 'list-versions', '-f', 'file-1');

    expect(console_lines.join('\n')).toContain('No versions found for this file.');
  });
});

describe.each(WORKLOADS)('atlas $name list-permissions', (workload) => {
  it('asks for the named snapshot and reports an empty capture', async () => {
    await run(workload, 'list-permissions', '-s', 'snap-3');

    expect(calls.permissions).toHaveBeenCalledWith('tenant-1', workload.owner_id, 'snap-3');
    expect(stdout.text()).toContain('Permissions');
    expect(console_lines.join('\n')).toContain('No non-inherited permissions are recorded');
  });

  it('defaults to the newest snapshot when -s is not given', async () => {
    await run(workload, 'list-permissions');

    expect(calls.permissions).toHaveBeenCalledWith('tenant-1', workload.owner_id, undefined);
  });
});
