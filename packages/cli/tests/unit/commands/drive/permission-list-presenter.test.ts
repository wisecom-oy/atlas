import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DrivePermission, DrivePermissionListing } from '@wisecom/atlas-types';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { report_permission_listing } from '@/commands/drive/permission-list-presenter';

let stdout: CapturedStdout;

function listing(permissions: DrivePermission[]): DrivePermissionListing {
  return {
    snapshot_id: 'snap-1',
    items: [
      {
        file_id: 'file-1',
        drive_id: 'drive-1',
        path: '/Shared/plan.txt',
        kind: 'file',
        permissions,
      },
    ],
    folder_colors: [],
  };
}

async function rendered(permissions: DrivePermission[]): Promise<string> {
  await report_permission_listing('Permissions', listing(permissions));
  return stdout.text();
}

beforeEach(() => {
  stdout = capture_stdout({ columns: 240 });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
});

describe('report_permission_listing', () => {
  it('names the snapshot and the path, kind and roles of each grant', async () => {
    const text = await rendered([
      {
        roles: ['read', 'write'],
        granted_to: {
          type: 'user',
          display_name: 'Example User',
          email: 'user@example.com',
        },
      },
    ]);

    expect(text).toMatch(/Snapshot:\s+snap-1/);
    expect(text).toContain('/Shared/plan.txt');
    expect(text).toContain('file');
    expect(text).toContain('read, write');
    expect(text).toContain('Example User <user@example.com> (user)');
  });

  it('falls back to the login name, then the id, and spells out a site group', async () => {
    const text = await rendered([
      { roles: ['read'], granted_to: { type: 'site_group', login_name: 'Members' } },
      { roles: ['read'], granted_to: { type: 'application', id: 'app-1' } },
      { roles: ['read'], granted_to: { type: 'device' } },
    ]);

    expect(text).toContain('Members (site group)');
    expect(text).toContain('app-1 (application)');
    expect(text).toContain('(device)');
  });

  it('marks a grant with no recorded grantee as unknown', async () => {
    expect(await rendered([{ roles: ['owner'] }])).toContain('unknown');
  });

  it('describes a sharing link with its expiry, password, download block and invitees', async () => {
    const text = await rendered([
      {
        roles: ['read'],
        link: { type: 'view', scope: 'organization', prevents_download: true },
        expires_at: '2026-12-31T00:00:00Z',
        has_password: true,
        granted_to_identities: [{ type: 'user', display_name: 'Guest Example' }],
      },
    ]);

    expect(text).toContain(
      'view link, organization (expires 2026-12-31T00:00:00Z, password, no download, ' +
        'Guest Example (user))',
    );
  });

  it('describes a sharing link with no limits as type and scope alone', async () => {
    const text = await rendered([{ roles: ['write'], link: { type: 'edit', scope: 'anonymous' } }]);

    expect(text).toContain('edit link, anonymous');
    expect(text).not.toContain('anonymous (');
  });
});
