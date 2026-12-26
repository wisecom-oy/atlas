import { stripVTControlCharacters } from 'node:util';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  ONEDRIVE_STATUS_USE_CASE_TOKEN,
  SHAREPOINT_STATUS_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';

const TENANT_ID = 'test-tenant';
const OWNER_EMAIL = 'user@example.com';
const OWNER_OBJECT_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const SITE_URL = 'https://contoso.sharepoint.com/sites/Example';
const SITE_ID = `contoso.sharepoint.com,${OWNER_OBJECT_ID},11111111-1111-1111-1111-111111111111`;

const ONEDRIVE_STATUS = {
  owner_id: OWNER_OBJECT_ID,
  last_backup_at: new Date('2026-08-01T10:00:00Z'),
  last_snapshot_id: 'od-snap-1',
  total_drives: 2,
  drives: [
    {
      drive_id: 'd1',
      drive_name: 'OneDrive',
      has_backup: true,
      pending_changes: 4,
      failed_items: 0,
      is_up_to_date: false,
    },
    {
      drive_id: 'd2',
      drive_name: 'Archive',
      has_backup: false,
      pending_changes: 0,
      failed_items: 0,
      is_up_to_date: false,
    },
  ],
  is_up_to_date: false,
  total_pending_changes: 4,
  total_failed_items: 0,
};

const SHAREPOINT_STATUS = {
  site_id: SITE_ID,
  last_backup_at: undefined,
  last_snapshot_id: undefined,
  total_libraries: 1,
  libraries: [
    {
      drive_id: 'l1',
      drive_name: 'Documents',
      has_backup: false,
      pending_changes: 0,
      failed_items: 0,
      is_up_to_date: false,
    },
  ],
  is_up_to_date: false,
  total_pending_changes: 0,
  total_failed_items: 0,
};

interface Harness {
  program: Command;
  check_onedrive_status: Mock;
  check_sharepoint_status: Mock;
  resolve_user: Mock;
  resolve_site: Mock;
}

function harness(): Harness {
  const container = new Container();
  const check_onedrive_status = vi.fn().mockResolvedValue(ONEDRIVE_STATUS);
  const check_sharepoint_status = vi.fn().mockResolvedValue(SHAREPOINT_STATUS);
  const resolve_user = vi.fn().mockResolvedValue({
    object_id: OWNER_OBJECT_ID,
    email: OWNER_EMAIL,
    display_name: 'Example User',
  });
  const resolve_site = vi.fn().mockResolvedValue({
    site_id: SITE_ID,
    site_url: SITE_URL,
    display_name: 'Example',
  });

  container.bind(ONEDRIVE_STATUS_USE_CASE_TOKEN).toConstantValue({ check_onedrive_status });
  container.bind(SHAREPOINT_STATUS_USE_CASE_TOKEN).toConstantValue({ check_sharepoint_status });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user });
  container.bind(SHAREPOINT_CONNECTOR_TOKEN).toConstantValue({ resolve_site });
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: TENANT_ID });

  const program = new Command();
  program.exitOverride();
  register_onedrive_command(program, () => container);
  register_sharepoint_command(program, () => container);
  return { program, check_onedrive_status, check_sharepoint_status, resolve_user, resolve_site };
}

describe('drive status commands (issue #163)', () => {
  let h: Harness;
  let output: string[];

  beforeEach(() => {
    output = [];
    const capture = (...args: unknown[]): void => {
      output.push(args.join(' '));
    };
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    h = harness();
  });

  it('checks OneDrive status under the resolved owner object id', async () => {
    await h.program.parseAsync(['onedrive', 'status', '-o', OWNER_EMAIL], { from: 'user' });

    expect(h.resolve_user).toHaveBeenCalledWith(TENANT_ID, OWNER_EMAIL, {
      purpose: 'microsoft_365',
    });
    expect(h.check_onedrive_status).toHaveBeenCalledWith(TENANT_ID, OWNER_OBJECT_ID);
  });

  it('reports the last snapshot and the overall pending verdict', async () => {
    await h.program.parseAsync(['onedrive', 'status', '-o', OWNER_OBJECT_ID], { from: 'user' });

    const text = output.join('\n');
    expect(text).toContain('od-snap-1');
    expect(text).toContain('4 pending change(s)');
    expect(text).toContain('1 drive(s) never backed up');
  });

  it('checks SharePoint status under the resolved composite site id', async () => {
    await h.program.parseAsync(['sharepoint', 'status', '--site', SITE_URL], { from: 'user' });

    expect(h.resolve_site).toHaveBeenCalledWith({ tenant_id: TENANT_ID, site_url_or_id: SITE_URL });
    expect(h.check_sharepoint_status).toHaveBeenCalledWith(TENANT_ID, SITE_ID);
  });

  it('warns when a site has never been backed up', async () => {
    await h.program.parseAsync(['sharepoint', 'status', '--site', SITE_ID], { from: 'user' });

    expect(h.resolve_site).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('No previous backup found for this site.');
  });

  it('says which drives the next backup reads in full, and why (issue #1224)', async () => {
    const backed_up = { ...SHAREPOINT_STATUS.libraries[0], has_backup: true };
    h.check_sharepoint_status.mockResolvedValue({
      ...SHAREPOINT_STATUS,
      total_libraries: 3,
      libraries: [
        { ...backed_up, drive_name: 'Current', is_up_to_date: true },
        {
          ...backed_up,
          drive_name: 'Emptied',
          full_read_pending: true,
          checkpoint_expired: true,
        },
        { ...backed_up, drive_name: 'Upgraded', full_read_pending: true, pending_changes: 7 },
      ],
      total_pending_changes: 7,
    });
    const table: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...rest) => {
      table.push(stripVTControlCharacters(String(chunk)));
      const done = rest.find((arg) => typeof arg === 'function');
      if (typeof done === 'function') done();
      return true;
    });

    await h.program.parseAsync(['sharepoint', 'status', '--site', SITE_ID], { from: 'user' });
    write.mockRestore();

    const rows = table.join('');
    expect(rows).toMatch(/Current\s+up-to-date\s+0\s+0/);
    expect(rows).toMatch(/Emptied\s+checkpoint expired, full re-read pending\s+0\s+0/);
    expect(rows).toMatch(/Upgraded\s+full re-read pending\s+7\s+0/);
    expect(output.join('\n')).toContain(
      'Overall: 7 pending change(s), 1 library(s) with an expired checkpoint, ' +
        '1 library(s) with a full re-read pending across 3 library(s)',
    );
  });

  it('reports failed-item ledger entries and peek failures rather than "up to date" (#630)', async () => {
    h.check_sharepoint_status.mockResolvedValue({
      ...SHAREPOINT_STATUS,
      last_backup_at: new Date('2026-08-01T10:00:00Z'),
      last_snapshot_id: 'sp-snap-1',
      libraries: [
        {
          drive_id: 'l1',
          drive_name: 'Documents',
          has_backup: true,
          pending_changes: 0,
          failed_items: 2,
          is_up_to_date: false,
        },
        {
          drive_id: 'l2',
          drive_name: 'Archive',
          has_backup: true,
          pending_changes: 0,
          failed_items: 0,
          is_up_to_date: false,
          peek_error: 'ThrottledError: retry budget exhausted',
        },
      ],
      total_failed_items: 2,
    });

    await h.program.parseAsync(['sharepoint', 'status', '--site', SITE_ID], { from: 'user' });

    const text = output.join('\n');
    expect(text).toContain('2 failed item(s) awaiting retry or skipped');
    expect(text).toContain('1 library(s) could not be checked');
    expect(text).toContain('Archive: ThrottledError: retry budget exhausted');
    expect(text).not.toContain('is up to date');
  });
});
