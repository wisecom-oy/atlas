import { describe, expect, it, vi } from 'vitest';
import type {
  DriveAccessGrantRequest,
  SharePointManifestEntry,
  SharePointRestoreOptions,
  SharePointSiteConnector,
} from '@wisecom/atlas-types';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { SharingRestoreTally } from '@wisecom/atlas-drive/restore/sharing-restore-tally';
import {
  restore_sharepoint_item_metadata,
  type ItemMetadataRestoreTarget,
} from '@/services/restore/restore-item-metadata';

/** Folder entries of a SharePoint restore: permissions reapplied on the folder they place. */

const GRANT = { roles: ['read'], granted_to: { type: 'user' as const, id: 'user-object-id' } };
const OPTIONS: SharePointRestoreOptions = { snapshot_id: 'snap-1' };

function folder(file_name: string, fields: Partial<SharePointManifestEntry> = {}) {
  return {
    file_id: `id-${file_name}`,
    drive_id: 'source-drive',
    file_name,
    parent_path: '/Shared',
    size_bytes: 0,
    backup_at: '2026-11-01T00:00:00Z',
    change_type: 'created',
    kind: 'folder',
    permissions: [GRANT],
    ...fields,
  } satisfies SharePointManifestEntry;
}

type GrantAccess = (
  drive_id: string,
  item_id: string,
  request: DriveAccessGrantRequest,
) => Promise<{ status: 'applied' }>;

function rig(grant_item_access: GrantAccess = async () => ({ status: 'applied' })) {
  const create_folder = vi.fn(
    async (_drive: unknown, parent: string, name: string) => `${parent}/${name}`,
  );
  const grant = vi.fn(grant_item_access);
  const connector = {
    create_folder,
    grant_item_access: grant,
    create_item_link: vi.fn(),
  } as unknown as SharePointSiteConnector;
  const tally = new SharingRestoreTally();
  const sharing = { connector, restore_permissions: true, tally };
  const target: ItemMetadataRestoreTarget = {
    tenant_id: 'tenant-1',
    target_site: 'target-site',
    restore_root: '/Restore-1',
    folder_ids: new Map(),
    refusals: new RestoreWriteRefusals(),
    resolve_destination: (entry) => (entry.file_name === 'Unplaced' ? undefined : 'target-drive'),
  };
  const errors: string[] = [];
  const restore = (entries: SharePointManifestEntry[], options = OPTIONS) =>
    restore_sharepoint_item_metadata(connector, entries, target, sharing, options, errors);
  return { restore, create_folder, grant, tally, errors };
}

describe('restore_sharepoint_item_metadata', () => {
  it('creates the folder under the restore root and grants its permission there', async () => {
    const { restore, create_folder, grant, tally, errors } = rig();

    const interrupted = await restore([folder('Team Docs')]);

    expect(interrupted).toBe(false);
    expect(create_folder.mock.calls.map((call) => call[2])).toEqual([
      'Restore-1',
      'Shared',
      'Team Docs',
    ]);
    expect(grant).toHaveBeenCalledWith(
      'target-drive',
      'root/Restore-1/Shared/Team Docs',
      expect.objectContaining({ roles: ['read'] }),
    );
    expect(tally.summary()).toEqual({ permissions_applied: 1 });
    expect(errors).toEqual([]);
  });

  it('leaves out an entry whose destination library cannot be resolved', async () => {
    const { restore, create_folder, grant } = rig();

    expect(await restore([folder('Unplaced')])).toBe(false);
    expect(create_folder).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it('stops before the next entry once the run is interrupted', async () => {
    const { restore, create_folder } = rig();

    const interrupted = await restore([folder('Team Docs')], {
      ...OPTIONS,
      should_interrupt: () => true,
    });

    expect(interrupted).toBe(true);
    expect(create_folder).not.toHaveBeenCalled();
  });

  it('records an unexpected failure against the entry and carries on with the next', async () => {
    const { restore, grant, tally, errors } = rig(async (_drive, item_id) => {
      if (item_id.endsWith('Broken')) throw new Error('Graph returned HTTP 500');
      return { status: 'applied' };
    });

    const interrupted = await restore([folder('Broken'), folder('Team Docs')]);

    expect(interrupted).toBe(false);
    expect(errors).toEqual(['Broken: Graph returned HTTP 500']);
    expect(grant).toHaveBeenCalledTimes(2);
    expect(tally.summary()).toEqual({ permissions_applied: 1 });
  });

  it('records a non-Error failure by its string form', async () => {
    const { restore, errors } = rig(async () => {
      throw 'socket closed';
    });

    await restore([folder('Team Docs')]);

    expect(errors).toEqual(['Team Docs: socket closed']);
  });

  it('ends the restore with the missing write grant when Graph refuses the write as accessDenied', async () => {
    const { restore, create_folder, grant, errors } = rig();
    create_folder.mockRejectedValue(graph_error(403, 'accessDenied', 'Access denied'));

    await expect(restore([folder('First'), folder('Second')])).rejects.toMatchObject({
      name: 'MissingGraphPermissionsError',
      code: 'ATLAS_AUTH_DENIED',
    });
    expect(create_folder).toHaveBeenCalledTimes(1);
    expect(grant).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('reports the run as interrupted when the failure is the run being cancelled', async () => {
    const controller = new AbortController();
    const { restore, grant, errors } = rig(async () => {
      controller.abort(new Error('operator cancelled'));
      throw new Error('aborted');
    });

    const interrupted = await run_with_abort_signal(controller.signal, () =>
      restore([folder('First'), folder('Second')]),
    );

    expect(interrupted).toBe(true);
    expect(grant).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });
});
