import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN,
  SHAREPOINT_VERIFICATION_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import {
  execute_sharepoint_backup,
  execute_sharepoint_list_sites,
  execute_sharepoint_restore,
  execute_sharepoint_verify,
} from '@/commands/sharepoint/command.handlers';

const SITE_ID = '00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const TARGET_ID = '00000000-0000-0000-0000-000000000003,00000000-0000-0000-0000-000000000004';

let container: Container;
let connector: { list_sites: ReturnType<typeof vi.fn>; resolve_site: ReturnType<typeof vi.fn> };
let stdout: CapturedStdout;
let console_lines: string[];

function site(id: string, kind: 'site' | 'file_storage_container' = 'site') {
  return {
    site_id: id,
    display_name: `Name ${id}`,
    site_url: `https://contoso.sharepoint.com/sites/${id}`,
    kind,
  };
}

function backup_result(summary: Record<string, unknown>, snapshot_id?: string) {
  return {
    site_id: SITE_ID,
    snapshot: snapshot_id ? { snapshot_id } : undefined,
    interrupted: false,
    summary: {
      libraries_scanned: 2,
      files_changed: 3,
      files_stored: 2,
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
  };
}

const logged = (): string => console_lines.join('\n');

beforeEach(() => {
  connector = {
    list_sites: vi.fn().mockResolvedValue([]),
    resolve_site: vi.fn().mockResolvedValue(site('site-1')),
  };
  container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(SHAREPOINT_CONNECTOR_TOKEN).toConstantValue(connector);
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  stdout = capture_stdout({ columns: 200 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('execute_sharepoint_list_sites', () => {
  it('tabulates every site and flags SharePoint Embedded containers as not backed up', async () => {
    connector.list_sites.mockResolvedValue([site('a'), site('b', 'file_storage_container')]);

    await execute_sharepoint_list_sites(container, {});

    expect(connector.list_sites).toHaveBeenCalledWith('tenant-1');
    const text = stdout.text();
    expect(text).toContain('https://contoso.sharepoint.com/sites/a');
    expect(text).toContain('container (not backed up)');
    expect(logged()).toContain('2 site(s) found.');
    expect(logged()).toContain('1 of them are SharePoint Embedded containers');
  });

  it('says nothing about containers when every site is a regular site', async () => {
    connector.list_sites.mockResolvedValue([site('a')]);

    await execute_sharepoint_list_sites(container, { tenant: 'tenant-2' });

    expect(connector.list_sites).toHaveBeenCalledWith('tenant-2');
    expect(logged()).not.toContain('SharePoint Embedded');
  });

  it('says so when the tenant has no sites', async () => {
    await execute_sharepoint_list_sites(container, {});

    expect(logged()).toContain('No SharePoint sites found.');
  });
});

describe('execute_sharepoint_backup reporting', () => {
  function run_backup(results: ReturnType<typeof backup_result>[]): Promise<void> {
    const backup_site_tree = vi.fn().mockResolvedValue(results);
    container
      .bind(SHAREPOINT_SITE_TREE_BACKUP_USE_CASE_TOKEN)
      .toConstantValue({ backup_site_tree });
    return execute_sharepoint_backup(container, { site: 'site-1', full: true });
  }

  it('prints the snapshot, the deleted count and the version tally', async () => {
    await run_backup([
      backup_result({ deleted_items: 4, versions_stored: 5, versions_unavailable: 1 }, 'snap-1'),
    ]);

    expect(logged()).toContain('Snapshot snap-1 created');
    expect(logged()).toContain('Versions: 5 stored, 1 unavailable (expired)');
    const text = stdout.text();
    expect(text).toContain('deleted');
    expect(text).toMatch(/Libraries scanned:\s+2/);
  });

  it('reports a run with no changes as a skipped snapshot and a healthy run', async () => {
    await run_backup([backup_result({ no_snapshot_reason: 'no_changes' })]);

    expect(logged()).toContain('No SharePoint changes detected. Snapshot skipped.');
    expect(logged()).toContain('Status: HEALTHY');
    expect(process.exitCode).toBeUndefined();
  });

  it('warns that nothing exists when the site holds no content', async () => {
    await run_backup([backup_result({ no_snapshot_reason: 'no_content' })]);

    expect(logged()).toContain('No SharePoint content found. Nothing was backed up');
  });

  it('counts the sites of a subsite tree', async () => {
    await run_backup([backup_result({}, 'snap-1'), backup_result({}, 'snap-2')]);

    expect(logged()).toContain('Backed up 2 site(s) including subsites');
  });
});

describe('execute_sharepoint_restore', () => {
  it('resolves the target site and passes every restore option through', async () => {
    connector.resolve_site.mockResolvedValue(site(TARGET_ID));
    const restore_sharepoint = vi.fn().mockResolvedValue({
      snapshot_id: 'snap-1',
      files_restored: 2,
      folders_created: 1,
      files_skipped: 0,
      errors: [],
      outcome_unknown: [],
      interrupted: false,
    });
    container.bind(SHAREPOINT_RESTORE_USE_CASE_TOKEN).toConstantValue({ restore_sharepoint });

    await execute_sharepoint_restore(container, {
      site: SITE_ID,
      snapshot: 'snap-1',
      targetSite: 'https://contoso.sharepoint.com/sites/target',
      fileFilter: ['/Docs/a.txt'],
      conflict: 'rename',
      destination: '/Restored',
      name: 'copy.txt',
      restorePermissions: true,
    });

    expect(connector.resolve_site).toHaveBeenCalledWith({
      tenant_id: 'tenant-1',
      site_url_or_id: 'https://contoso.sharepoint.com/sites/target',
    });
    expect(restore_sharepoint).toHaveBeenCalledWith(
      'tenant-1',
      SITE_ID,
      expect.objectContaining({
        snapshot_id: 'snap-1',
        target_site_id: TARGET_ID,
        file_filter: ['/Docs/a.txt'],
        conflict_behavior: 'rename',
        destination: '/Restored',
        rename_to: 'copy.txt',
        restore_permissions: true,
      }),
    );
    expect(logged()).toContain(`Target site: Name ${TARGET_ID} (${TARGET_ID})`);
  });
});

describe('execute_sharepoint_verify', () => {
  const verify_sharepoint_snapshot = vi.fn();

  function run_verify(result: Record<string, unknown>, fast?: boolean): Promise<void> {
    verify_sharepoint_snapshot.mockReset().mockResolvedValue(result);
    container
      .bind(SHAREPOINT_VERIFICATION_USE_CASE_TOKEN)
      .toConstantValue({ verify_sharepoint_snapshot });
    return execute_sharepoint_verify(container, {
      site: SITE_ID,
      snapshot: 'snap-1',
      ...(fast === undefined ? {} : { fast }),
    });
  }

  it('passes --fast to the verification use case', async () => {
    await run_verify({ total_checked: 1, failed_file_ids: [], index_issues: [] }, true);

    expect(verify_sharepoint_snapshot).toHaveBeenCalledWith(expect.anything(), SITE_ID, 'snap-1', {
      fast: true,
    });
  });

  it('reports success when every entry passed', async () => {
    await run_verify({ total_checked: 8, failed_file_ids: [], index_issues: [] });

    expect(logged()).toContain('All 8 entries passed verification');
    expect(process.exitCode).toBeUndefined();
  });

  it('lists each blob mismatch and index issue and exits 1', async () => {
    await run_verify({
      total_checked: 8,
      failed_file_ids: ['file-1'],
      index_issues: ['missing version index'],
    });

    expect(logged()).toContain('Failures: files=1, index=1');
    const text = stdout.text();
    expect(text).toContain('blob mismatch: file-1');
    expect(text).toContain('index: missing version index');
    expect(process.exitCode).toBe(1);
  });
});
