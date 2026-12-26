import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import { ATLAS_CONFIG_TOKEN, logger } from '@wisecom/atlas-core';
import {
  ONEDRIVE_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_SAVE_USE_CASE_TOKEN,
  ONEDRIVE_VERIFICATION_USE_CASE_TOKEN,
  RESTORE_USE_CASE_TOKEN,
  SAVE_USE_CASE_TOKEN,
  SHAREPOINT_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_SAVE_USE_CASE_TOKEN,
  SnapshotChainGapError,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { EXIT_PARTIAL } from '@/command-run-outcome';
import { EXIT_CONTENT_UNREADABLE } from '@/command-unreadable-objects';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_outlook_command } from '@/commands/outlook/outlook.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';
import { handle_fatal_error } from '@/fatal-error';

/** Issue #1217: the CLI never shows a result with an older snapshot missing as a complete one. */
const OWNER = '9a1f4d2e-6b3c-4a5e-8d7f-2e3a4b5c6d7e';
const SITE = '00000000-0000-0000-0000-000000000000,11111111-1111-1111-1111-111111111111';
const LOST = 'snap-lost';

/** The fields any of the restore and save results has, all clean. */
const CLEAN_RESULT = {
  snapshot_id: 'snap-1',
  files_restored: 1,
  files_saved: 1,
  files_skipped: 0,
  folders_created: 0,
  restored_count: 1,
  saved_count: 1,
  attachment_count: 0,
  error_count: 0,
  attachment_error_count: 0,
  errors: [],
  verification_warnings: [],
  integrity_failures: [],
  outcome_unknown: [],
  interrupted: false,
  output_path: 'out.zip',
  total_bytes: 1,
};

const COMMANDS = [
  { args: ['outlook', 'restore', '-s', 'snap-1'], token: RESTORE_USE_CASE_TOKEN },
  { args: ['outlook', 'restore', '-m', OWNER], token: RESTORE_USE_CASE_TOKEN },
  { args: ['outlook', 'save', '-s', 'snap-1'], token: SAVE_USE_CASE_TOKEN },
  { args: ['outlook', 'save', '-m', OWNER], token: SAVE_USE_CASE_TOKEN },
  {
    args: ['onedrive', 'restore', '-o', OWNER, '-s', 'snap-1'],
    token: ONEDRIVE_RESTORE_USE_CASE_TOKEN,
  },
  { args: ['onedrive', 'save', '-o', OWNER, '-s', 'snap-1'], token: ONEDRIVE_SAVE_USE_CASE_TOKEN },
  {
    args: ['sharepoint', 'restore', '--site', SITE, '-s', 'snap-1'],
    token: SHAREPOINT_RESTORE_USE_CASE_TOKEN,
  },
  {
    args: ['sharepoint', 'save', '--site', SITE, '-s', 'snap-1'],
    token: SHAREPOINT_SAVE_USE_CASE_TOKEN,
  },
];

const METHODS = [
  'restore_snapshot',
  'restore_mailbox',
  'restore_onedrive',
  'restore_sharepoint',
  'save_snapshot',
  'save_mailbox',
  'verify_onedrive_snapshot',
];

let previous: typeof process.exitCode;
let errors: string[];
const success = vi.fn();
const info = vi.fn();

beforeEach(() => {
  previous = process.exitCode;
  process.exitCode = undefined;
  errors = [];
  success.mockClear();
  info.mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(info);
  vi.spyOn(logger, 'success').mockImplementation(success);
  vi.spyOn(logger, 'error').mockImplementation((message: string) => void errors.push(message));
});

afterEach(() => {
  process.exitCode = previous;
  vi.restoreAllMocks();
});

/** Runs one command against a use case that answers with `run`. */
async function run_command(args: string[], token: symbol, run: unknown): Promise<void> {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve_user: vi.fn().mockResolvedValue({ object_id: OWNER }),
  });
  container.bind(token).toConstantValue(Object.fromEntries(METHODS.map((name) => [name, run])));
  const program = new Command();
  program.exitOverride();
  for (const register of [
    register_outlook_command,
    register_onedrive_command,
    register_sharepoint_command,
  ]) {
    register(program, () => container);
  }
  await program.parseAsync(args, { from: 'user' });
}

describe.each(COMMANDS)('$args with --allow-incomplete', ({ args, token }) => {
  it('passes the option on, names the missing snapshot and exits partial', async () => {
    const run = vi.fn().mockResolvedValue({ ...CLEAN_RESULT, missing_snapshot_ids: [LOST] });

    await run_command([...args, '--allow-incomplete'], token, run);

    expect(run.mock.calls[0]?.at(-1)).toMatchObject({ allow_incomplete: true });
    expect(errors.join('\n')).toContain(LOST);
    expect(errors.join('\n')).toContain('The result is incomplete');
    expect(process.exitCode).toBe(EXIT_PARTIAL);
    expect(success).not.toHaveBeenCalled();
  });

  it('does not set the option by itself, and says nothing about a chain without links', async () => {
    const run = vi.fn().mockResolvedValue({ ...CLEAN_RESULT, chain_unverified: true });

    await run_command(args, token, run);

    expect(run.mock.calls[0]?.at(-1)).not.toHaveProperty('allow_incomplete');
    expect(errors).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });
});

describe('verify and refusals', () => {
  it('notes on verify that a chain could not be checked, and still exits 0', async () => {
    const result = { total_checked: 1, failed_file_ids: [], index_issues: [], unreadable_keys: [] };
    const run = vi.fn().mockResolvedValue({ ...result, chain_unverified: true });

    const args = ['onedrive', 'verify', '-o', OWNER, '-s', 'snap-1'];
    await run_command(args, ONEDRIVE_VERIFICATION_USE_CASE_TOKEN, run);

    expect(info).toHaveBeenCalledWith(expect.stringContaining('Not checked for missing older'));
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 9 on a refusal and offers --allow-incomplete instead of a quarantine', () => {
    const key = `onedrive/manifests/${OWNER}/${LOST}.json`;

    handle_fatal_error(new SnapshotChainGapError(`${LOST} is missing`, [LOST], [key]));

    expect(process.exitCode).toBe(EXIT_CONTENT_UNREADABLE);
    expect(errors.join('\n')).toContain('--allow-incomplete');
    expect(errors.join('\n')).not.toContain('quarantine');
  });
});
