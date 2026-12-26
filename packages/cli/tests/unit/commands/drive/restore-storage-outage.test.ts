import { Command } from 'commander';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { bind_onedrive } from '@wisecom/atlas-onedrive';
import { bind_sharepoint } from '@wisecom/atlas-sharepoint';
import {
  ONEDRIVE_CONNECTOR_TOKEN,
  ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  StorageUnavailableError,
  TENANT_CONTEXT_FACTORY_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type DriveUploadTarget,
  type LargeFileContent,
} from '@wisecom/atlas-types';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import {
  readable_indexes,
  readable_summaries,
} from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';
import { handle_fatal_error } from '@/fatal-error';

/** Issue #1225: a storage failure during a drive restore exits with its own code, as `save` does. */

const SITE_ID = '00000000-0000-0000-0000-000000000000,11111111-1111-1111-1111-111111111111';
const OWNER_ID = '22222222-2222-2222-2222-222222222222';
const SMALL_BYTES = 2048;
/** Above the 4 MiB stream threshold, so storage is read inside the upload. */
const LARGE_BYTES = 5 * 1024 * 1024;

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
const REFUSED = Object.assign(new Error('Access Denied'), {
  name: 'AccessDenied',
  $metadata: { httpStatusCode: 403 },
});

const ONEDRIVE = ['onedrive', '-o', OWNER_ID] as const;
const SHAREPOINT = ['sharepoint', '--site', SITE_ID] as const;
const COMMANDS = [ONEDRIVE, SHAREPOINT].flatMap(([workload, ...scope]) => [
  { name: `${workload} restore`, argv: [workload, 'restore', ...scope, '-s', 'snap-1'] },
  {
    name: `${workload} restore-version`,
    argv: [workload, 'restore-version', ...scope, '--before', '2026-03-10'],
  },
]);

/** One file as both the snapshot and the version index record it. */
function stored_file(size_bytes: number): Record<string, unknown> {
  return {
    file_id: 'file-1',
    drive_id: 'drive-1',
    file_name: 'report.docx',
    parent_path: '/Documents',
    size_bytes,
    storage_key: 'data/file-1',
    checksum: 'abc',
    change_type: 'created',
    backup_at: '2026-03-01T00:00:00.000Z',
    last_modified_at: '2026-03-01T00:00:00.000Z',
    version_id: '1.0',
  };
}

function manifest_repository(size_bytes: number): Record<string, unknown> {
  return {
    find_by_snapshot: async () => ({
      snapshot_id: 'snap-1',
      owner_id: OWNER_ID,
      created_at: new Date('2026-03-01T00:00:00Z'),
      entries: [stored_file(size_bytes)],
    }),
    list_snapshot_summaries: async () => readable_summaries([]),
    read_manifest_at: async () => undefined,
  };
}

function index_repository(size_bytes: number): Record<string, unknown> {
  const list = async (): Promise<unknown> =>
    readable_indexes([{ file_id: 'file-1', versions: [stored_file(size_bytes)] }]);
  return { list_readable_by_owner: list, list_readable_by_site: list };
}

/** The real restore services over storage that fails every content read. */
function container_failing_with(size_bytes: number, failure: Error): Container {
  const container = new Container();
  const read = async (): Promise<never> => {
    throw failure;
  };
  const ctx = { storage: { get: read, get_stream: read }, destroy: (): void => undefined };
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container
    .bind(TENANT_CONTEXT_FACTORY_TOKEN)
    .toConstantValue({ create_readonly: async () => ctx });
  container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve: async (_tenant: string, id: string) => ({ object_id: id, user_principal_name: id }),
    resolve_user: async (_tenant: string, id: string) => ({
      object_id: id,
      user_principal_name: id,
    }),
  });
  bind_onedrive(container);
  bind_sharepoint(container);
  const connector = {
    ...stub_drive_restore_connector([{ drive_id: 'drive-1', drive_name: 'Documents' }]).connector,
    upload_large_file: async (_target: DriveUploadTarget, content: LargeFileContent) => {
      if (Buffer.isBuffer(content)) throw new Error('expected a stream');
      for await (const chunk of content.chunks) expect(chunk).toBeDefined();
      return 'item-1';
    },
  };
  for (const token of [ONEDRIVE_CONNECTOR_TOKEN, SHAREPOINT_CONNECTOR_TOKEN]) {
    container.rebind(token).toConstantValue(connector);
  }
  for (const token of [ONEDRIVE_MANIFEST_REPOSITORY_TOKEN, SHAREPOINT_MANIFEST_REPOSITORY_TOKEN]) {
    container.rebind(token).toConstantValue(manifest_repository(size_bytes));
  }
  for (const token of [
    ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
    SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  ]) {
    container.rebind(token).toConstantValue(index_repository(size_bytes));
  }
  return container;
}

let printed: string[];

beforeEach(() => {
  printed = [];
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

async function run(argv: readonly string[], size_bytes: number, failure: Error): Promise<string> {
  const program = new Command().exitOverride();
  const container = container_failing_with(size_bytes, failure);
  register_onedrive_command(program, () => container);
  register_sharepoint_command(program, () => container);
  await program.parseAsync([...argv], { from: 'user' }).catch(handle_fatal_error);
  return printed.join('\n');
}

describe.each(COMMANDS)('$name when storage fails (issue #1225)', ({ argv }) => {
  it.each([
    ['buffered', SMALL_BYTES],
    ['streamed', LARGE_BYTES],
  ])('exits 3 when storage stops answering for a %s file', async (_shape, size_bytes) => {
    const output = await run(argv, size_bytes, UNREACHABLE);

    expect(output).toContain('restore stopped after 0 file(s) restored');
    expect(output).toContain('Atlas code: ATLAS_STORAGE_UNAVAILABLE');
    expect(process.exitCode).toBe(3);
  });

  it.each([
    ['buffered', SMALL_BYTES],
    ['streamed', LARGE_BYTES],
  ])('exits 4 when storage refuses the read of a %s file', async (_shape, size_bytes) => {
    const output = await run(argv, size_bytes, REFUSED);

    expect(output).toContain('Access Denied');
    expect(output).not.toMatch(/ReadWrite\.All|Microsoft Graph/);
    expect(process.exitCode).toBe(4);
  });
});
