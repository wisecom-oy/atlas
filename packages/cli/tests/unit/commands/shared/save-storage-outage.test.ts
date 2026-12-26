import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { bind_onedrive } from '@wisecom/atlas-onedrive';
import { bind_outlook } from '@wisecom/atlas-outlook';
import { bind_sharepoint } from '@wisecom/atlas-sharepoint';
import {
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  StorageUnavailableError,
  TENANT_CONTEXT_FACTORY_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { readable_summaries } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { outlook_stub_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { handle_fatal_error } from '@/fatal-error';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_outlook_command } from '@/commands/outlook/outlook.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';

/** Issue #1209: a storage failure during a save exits with its own code and publishes nothing. */

const SITE_ID = '00000000-0000-0000-0000-000000000000,11111111-1111-1111-1111-111111111111';
const OWNER_ID = '22222222-2222-2222-2222-222222222222';
/** Above the 4 MiB stream threshold, so the file is read as a stream. */
const LARGE_BYTES = 5 * 1024 * 1024;

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
const REFUSED = Object.assign(new Error('Access Denied'), {
  name: 'AccessDenied',
  $metadata: { httpStatusCode: 403 },
});

/** A manifest that lists one message or one file, read by the real save service. */
function manifest(entry: Record<string, unknown>): Record<string, unknown> {
  return {
    snapshot_id: 'snap-1',
    owner_id: OWNER_ID,
    created_at: new Date('2026-03-01T00:00:00Z'),
    entries: [entry],
    folders: [{ folder_id: 'inbox', display_name: 'Inbox', folder_path: 'Inbox' }],
  };
}

function drive_repository(size_bytes: number): Record<string, unknown> {
  const file = {
    file_id: 'file-1',
    file_name: 'report.docx',
    parent_path: '/Documents',
    size_bytes,
    storage_key: 'data/file-1',
    checksum: 'abc',
    change_type: 'created',
  };
  return {
    find_by_snapshot: async () => manifest(file),
    list_snapshot_summaries: async () => readable_summaries([]),
    list_snapshot_summaries_by_site: async () => readable_summaries([]),
    read_manifest_at: async () => undefined,
  };
}

function outlook_repository(): Record<string, unknown> {
  const message = {
    object_id: 'message-1',
    storage_key: 'data/message-1',
    checksum: 'abc',
    size_bytes: 10,
    folder_id: 'inbox',
    payload_format: 'mime',
  };
  return {
    find_by_snapshot: async () => manifest(message),
    list_by_owner: async () => [manifest(message)],
    ...outlook_stub_chain_reads(),
  };
}

interface SaveCase {
  readonly name: string;
  readonly register: (program: Command, get_container: () => Container) => void;
  readonly bind: (container: Container) => void;
  readonly argv: string[];
}

function onedrive_case(name: string, size_bytes: number): SaveCase {
  return {
    name,
    register: register_onedrive_command,
    bind: (container): void => {
      bind_onedrive(container);
      container
        .rebind(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN)
        .toConstantValue(drive_repository(size_bytes));
    },
    argv: ['onedrive', 'save', '-o', OWNER_ID, '-s', 'snap-1'],
  };
}

const SAVE_CASES: SaveCase[] = [
  {
    name: 'outlook save',
    register: register_outlook_command,
    bind: (container): void => {
      bind_outlook(container);
      container.rebind(MANIFEST_REPOSITORY_TOKEN).toConstantValue(outlook_repository());
      container.rebind(MAILBOX_CONNECTOR_TOKEN).toConstantValue({});
    },
    argv: ['outlook', 'save', '-s', 'snap-1'],
  },
  onedrive_case('onedrive save', 2048),
  onedrive_case('onedrive save of a streamed file', LARGE_BYTES),
  {
    name: 'sharepoint save',
    register: register_sharepoint_command,
    bind: (container): void => {
      bind_sharepoint(container);
      container
        .rebind(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
        .toConstantValue(drive_repository(2048));
    },
    argv: ['sharepoint', 'save', '--site', SITE_ID, '-s', 'snap-1'],
  },
];

/** The real save service over storage that serves the manifest and fails every content read. */
function container_failing_with(save_case: SaveCase, failure: Error): Container {
  const container = new Container();
  const read = async (): Promise<never> => {
    throw failure;
  };
  const ctx = { storage: { get: read, get_stream: read }, destroy: (): void => undefined };
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container
    .bind(TENANT_CONTEXT_FACTORY_TOKEN)
    .toConstantValue({ create_readonly: async () => ctx });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve: async (_tenant: string, id: string) => ({ object_id: id, user_principal_name: id }),
  });
  save_case.bind(container);
  return container;
}

let directory: string;
let output: string;
let printed: string[];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'atlas-save-outage-'));
  output = join(directory, 'export.zip');
  printed = [];
  process.exitCode = undefined;
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      printed.push(args.join(' '));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await rm(directory, { recursive: true, force: true });
});

async function run(save_case: SaveCase, failure: Error): Promise<void> {
  const program = new Command().exitOverride();
  save_case.register(program, () => container_failing_with(save_case, failure));
  await program
    .parseAsync([...save_case.argv, '--output', output, '-y'], { from: 'user' })
    .catch(handle_fatal_error);
}

describe.each(SAVE_CASES)('$name when storage fails (issue #1209)', (save_case) => {
  it('exits 3 with ATLAS_STORAGE_UNAVAILABLE and keeps the file at the output path', async () => {
    await writeFile(output, 'earlier archive');

    await run(save_case, UNREACHABLE);

    expect(printed.join('\n')).toContain('Atlas code: ATLAS_STORAGE_UNAVAILABLE');
    expect(process.exitCode).toBe(3);
    expect(await readdir(directory)).toEqual(['export.zip']);
    expect(await readFile(output, 'utf8')).toBe('earlier archive');
  });

  it('exits 4 when storage refuses the read, and writes no archive', async () => {
    await run(save_case, REFUSED);

    expect(printed.join('\n')).toContain('Access Denied');
    expect(process.exitCode).toBe(4);
    expect(await readdir(directory)).toEqual([]);
  });
});
