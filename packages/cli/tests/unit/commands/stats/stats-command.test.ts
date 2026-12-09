import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  SHAREPOINT_CONNECTOR_TOKEN,
  STATS_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type StatsUseCase,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { register_stats_command } from '@/commands/stats/stats.command';
import { bucket_stats, drive_stats, mailbox_stats } from './stats-fixtures';

const SITE_ID = '00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';

let stats: { [K in keyof StatsUseCase]: ReturnType<typeof vi.fn> };
let resolve_user: ReturnType<typeof vi.fn>;
let resolve_site: ReturnType<typeof vi.fn>;
let stdout: CapturedStdout;
let logged: string[];
let errored: string[];

function program(): Command {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(STATS_USE_CASE_TOKEN).toConstantValue(stats);
  container
    .bind(USER_IDENTITY_RESOLVER_TOKEN)
    .toConstantValue({ resolve_user, resolve_by_object_id: vi.fn() });
  container.bind(SHAREPOINT_CONNECTOR_TOKEN).toConstantValue({ resolve_site });
  const root = new Command().exitOverride();
  register_stats_command(root, () => container);
  return root;
}

const run = (...args: string[]): Promise<Command> =>
  program().parseAsync(['node', 'atlas', 'stats', ...args]);

beforeEach(() => {
  stats = {
    get_bucket_stats: vi.fn().mockResolvedValue(bucket_stats()),
    get_mailbox_stats: vi.fn().mockResolvedValue(mailbox_stats()),
    get_onedrive_stats: vi.fn().mockResolvedValue(drive_stats('onedrive')),
    get_sharepoint_stats: vi.fn().mockResolvedValue(drive_stats('sharepoint')),
  };
  resolve_user = vi.fn().mockResolvedValue({
    object_id: 'owner-1',
    email: 'user@example.com',
    display_name: 'Example User',
  });
  resolve_site = vi.fn().mockResolvedValue({ site_id: SITE_ID, display_name: 'Example Site' });
  logged = [];
  errored = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errored.push(args.join(' '));
  });
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
});

describe('atlas stats service selection', () => {
  it('queries all three services for the configured tenant when no scope is given', async () => {
    await run();

    expect(stats.get_bucket_stats).toHaveBeenCalledWith('tenant-1');
    expect(stats.get_onedrive_stats).toHaveBeenCalledWith('tenant-1');
    expect(stats.get_sharepoint_stats).toHaveBeenCalledWith('tenant-1');
    const text = stdout.text();
    expect(text).toContain('Bucket Statistics');
    expect(text).toContain('Owners');
    expect(text).toContain('Sites');
  });

  it('limits the query to the service named by --service', async () => {
    await run('--service', 'onedrive');

    expect(stats.get_onedrive_stats).toHaveBeenCalledWith('tenant-1');
    expect(stats.get_bucket_stats).not.toHaveBeenCalled();
    expect(stats.get_sharepoint_stats).not.toHaveBeenCalled();
  });

  it('uses the tenant given by --tenant over the configured one', async () => {
    await run('--tenant', 'tenant-2', '--service', 'outlook');

    expect(stats.get_bucket_stats).toHaveBeenCalledWith('tenant-2');
  });

  it('resolves a --mailbox address and queries only that mailbox', async () => {
    await run('--mailbox', 'user@example.com');

    expect(resolve_user).toHaveBeenCalledWith('tenant-1', 'user@example.com', {
      purpose: 'stored_backups',
    });
    expect(stats.get_mailbox_stats).toHaveBeenCalledWith('tenant-1', 'owner-1');
    expect(stats.get_onedrive_stats).not.toHaveBeenCalled();
    expect(stdout.text()).toContain('Mailbox: owner-1');
  });

  it('uses an --owner object id as given without a lookup', async () => {
    await run('--owner', 'owner-9');

    expect(resolve_user).not.toHaveBeenCalled();
    expect(stats.get_onedrive_stats).toHaveBeenCalledWith('tenant-1', 'owner-9');
  });

  it('resolves a --site URL through the SharePoint connector', async () => {
    await run('--site', 'https://contoso.sharepoint.com/sites/example');

    expect(resolve_site).toHaveBeenCalledWith({
      tenant_id: 'tenant-1',
      site_url_or_id: 'https://contoso.sharepoint.com/sites/example',
    });
    expect(stats.get_sharepoint_stats).toHaveBeenCalledWith('tenant-1', SITE_ID);
  });

  it('accepts a --service that matches the scope flag', async () => {
    await run('--owner', 'owner-9', '--service', 'onedrive');

    expect(stats.get_onedrive_stats).toHaveBeenCalledWith('tenant-1', 'owner-9');
  });

  it('refuses two scope flags at once before querying anything', async () => {
    await expect(run('--mailbox', 'owner-1', '--owner', 'owner-2')).rejects.toThrow(
      'Use only one of --mailbox, --owner, or --site at a time',
    );
    expect(stats.get_mailbox_stats).not.toHaveBeenCalled();
    expect(stats.get_onedrive_stats).not.toHaveBeenCalled();
  });

  it('refuses a --service that conflicts with the scope flag', async () => {
    await expect(run('--site', SITE_ID, '--service', 'outlook')).rejects.toThrow(
      '--service outlook conflicts with the sharepoint scope flag',
    );
    expect(stats.get_sharepoint_stats).not.toHaveBeenCalled();
  });

  it('refuses the retired -s short flag', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await expect(run('-s', SITE_ID)).rejects.toThrow();
    expect(stats.get_sharepoint_stats).not.toHaveBeenCalled();
  });
});

describe('atlas stats --json', () => {
  it('prints one service result as a bare object', async () => {
    await run('--service', 'outlook', '--json');

    expect(JSON.parse(logged.join('\n'))).toEqual(bucket_stats());
  });

  it('keys several service results by service name', async () => {
    await run('--json');

    const payload = JSON.parse(logged.join('\n')) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['outlook', 'onedrive', 'sharepoint']);
    expect(payload['sharepoint']).toEqual(drive_stats('sharepoint'));
  });

  it('sends the owner lookup log line to stderr so stdout stays parseable JSON', async () => {
    await run('--mailbox', 'user@example.com', '--json');

    expect(JSON.parse(logged.join('\n'))).toEqual(mailbox_stats());
    expect(errored.join('\n')).toContain('Resolved user@example.com -> owner-1');
  });
});

describe('atlas stats --top', () => {
  it('shows only the first n owners in the drive table', async () => {
    await run('--service', 'onedrive', '--top', '1');

    const text = stdout.text();
    expect(text).toContain('user@example.com');
    expect(text).not.toContain('owner-b');
  });

  it('rejects a non-numeric --top before querying', async () => {
    await expect(run('--top', 'many')).rejects.toThrow('--top must be a positive integer');
    expect(stats.get_bucket_stats).not.toHaveBeenCalled();
  });
});
