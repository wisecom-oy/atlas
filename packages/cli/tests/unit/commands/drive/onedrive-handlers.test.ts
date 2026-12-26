import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  ONEDRIVE_BACKUP_USE_CASE_TOKEN,
  ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import {
  execute_onedrive_backup,
  execute_onedrive_verify,
} from '@/commands/onedrive/command.handlers';

let container: Container;
let stdout: CapturedStdout;
let console_lines: string[];

const logged = (): string => console_lines.join('\n');

beforeEach(() => {
  container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve_user: vi.fn().mockResolvedValue({
      object_id: 'owner-1',
      email: 'user@example.com',
      display_name: 'Example User',
    }),
    resolve_by_object_id: vi.fn(),
  });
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

describe('execute_onedrive_backup reporting', () => {
  function run_backup(
    summary: Record<string, unknown>,
    snapshot_id?: string,
  ): ReturnType<typeof vi.fn> {
    const backup_onedrive = vi.fn().mockResolvedValue({
      owner_id: 'owner-1',
      snapshot: snapshot_id ? { snapshot_id } : undefined,
      interrupted: false,
      summary: {
        drives_scanned: 1,
        files_changed: 4,
        files_stored: 3,
        files_deduplicated: 1,
        deleted_items: 0,
        cursor_updated: true,
        snapshot_created: snapshot_id !== undefined,
        versions_stored: 0,
        versions_unavailable: 0,
        errors: [],
        warnings: [],
        healthy: true,
        ...summary,
      },
    });
    container.bind(ONEDRIVE_BACKUP_USE_CASE_TOKEN).toConstantValue({ backup_onedrive });
    return backup_onedrive;
  }

  it('passes the folder scope and owner identity, then prints deletions and versions', async () => {
    const backup = run_backup(
      { deleted_items: 2, versions_stored: 6, versions_unavailable: 1 },
      'snap-1',
    );

    await execute_onedrive_backup(container, { owner: 'user@example.com', folder: '/Projects' });

    expect(backup).toHaveBeenCalledWith(
      'tenant-1',
      'owner-1',
      expect.objectContaining({
        force_full: false,
        folder_scope: '/Projects',
        owner_email: 'user@example.com',
        owner_display_name: 'Example User',
      }),
    );
    expect(logged()).toContain('Snapshot snap-1 created');
    expect(logged()).toContain('Versions: 6 stored, 1 unavailable (expired)');
    expect(stdout.text()).toContain('deleted');
    expect(logged()).toContain('Status: HEALTHY');
  });

  it('leaves the folder scope out when no --folder is given', async () => {
    const backup = run_backup({ no_snapshot_reason: 'no_changes' });

    await execute_onedrive_backup(container, { owner: 'owner-1', full: true });

    const options = backup.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(options).not.toHaveProperty('folder_scope');
    expect(options['force_full']).toBe(true);
    expect(logged()).not.toContain('Versions:');
  });

  it('warns that no snapshot exists when the drive holds nothing', async () => {
    run_backup({ no_snapshot_reason: 'no_content' });

    await execute_onedrive_backup(container, { owner: 'owner-1' });

    expect(logged()).toContain('No OneDrive content found. Nothing was backed up');
  });
});

describe('execute_onedrive_verify', () => {
  function run_verify(result: Record<string, unknown>): ReturnType<typeof vi.fn> {
    const verify_onedrive_snapshot = vi.fn().mockResolvedValue(result);
    container
      .bind(ONEDRIVE_VERIFICATION_USE_CASE_TOKEN)
      .toConstantValue({ verify_onedrive_snapshot });
    return verify_onedrive_snapshot;
  }

  it('verifies the named snapshot of the resolved owner and reports success', async () => {
    const verify = run_verify({ total_checked: 12, failed_file_ids: [], index_issues: [] });

    await execute_onedrive_verify(container, {
      owner: 'user@example.com',
      snapshot: 'snap-1',
      tenant: 'tenant-2',
    });

    expect(verify).toHaveBeenCalledWith('tenant-2', 'owner-1', 'snap-1', { fast: false });
    expect(logged()).toContain('All 12 entries passed verification');
    expect(process.exitCode).toBeUndefined();
  });

  it('passes --fast to the verification use case', async () => {
    const verify = run_verify({ total_checked: 1, failed_file_ids: [], index_issues: [] });

    await execute_onedrive_verify(container, {
      owner: 'owner-1',
      snapshot: 'snap-1',
      tenant: 'tenant-2',
      fast: true,
    });

    expect(verify).toHaveBeenCalledWith('tenant-2', 'owner-1', 'snap-1', { fast: true });
  });

  it('shows the three reasons apart (issue #1215)', async () => {
    run_verify({
      total_checked: 12,
      failed_file_ids: ['item-1', 'item-2', 'item-3'],
      failures: [
        { id: 'item-1', reason: 'absent' },
        { id: 'item-2', reason: 'damaged' },
        { id: 'item-3', reason: 'unreadable' },
      ],
      index_issues: [],
    });

    await execute_onedrive_verify(container, { owner: 'owner-1', snapshot: 'snap-1' });

    expect(stdout.text()).toContain('missing: item-1');
    expect(stdout.text()).toContain('blob mismatch: item-2');
    expect(stdout.text()).toContain('could not be read: item-3');
    expect(logged()).toContain('1 object(s) could not be read');
    expect(process.exitCode).toBe(1);
  });

  it('lists each blob mismatch and index issue and exits 1', async () => {
    run_verify({
      total_checked: 12,
      failed_file_ids: ['file-1', 'file-2'],
      index_issues: ['orphaned version index'],
    });

    await execute_onedrive_verify(container, { owner: 'owner-1', snapshot: 'snap-1' });

    expect(logged()).toContain('Failures: files=2, index=1');
    const text = stdout.text();
    expect(text).toContain('blob mismatch: file-2');
    expect(text).toContain('index: orphaned version index');
    expect(process.exitCode).toBe(1);
  });
});
