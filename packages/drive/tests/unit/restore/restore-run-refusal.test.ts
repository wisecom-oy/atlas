/**
 * Issue #871: which failures of a OneDrive or SharePoint restore write end the restore instead of
 * failing one file. Only a refusal that every later write would meet counts, following the 403 rule
 * of #957: an `AuthError`, or a raw Graph 403 whose code names a missing grant.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  MailboxNotLicensedError,
  MissingGraphPermissionsError,
} from '@wisecom/atlas-types';
import { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { is_restore_run_refusal, restore_write_failure } from '@/restore/restore-run-refusal';
import {
  ensure_drive_folder_path,
  folder_creator_noting_accepted,
  type DriveFolderCreator,
} from '@/restore/folder-path';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ACCESS_DENIED = graph_error(403, 'accessDenied');

describe('is_restore_run_refusal', () => {
  it.each([
    ['an AuthError', new AuthError('refused credentials')],
    ['a MailboxNotLicensedError', new MailboxNotLicensedError('MailboxNotEnabledForRESTAPI')],
    ['a 403 accessDenied', graph_error(403, 'accessDenied')],
    ['a 403 accessDenied in any case', graph_error(403, 'AccessDenied')],
    [
      'a wrapped 403 accessDenied',
      new Error('upload failed', { cause: graph_error(403, 'accessDenied') }),
    ],
  ])('counts %s', (_label, err) => {
    expect(is_restore_run_refusal(err)).toBe(true);
  });

  it.each([
    ['a 403 with another code', graph_error(403, 'notAllowed')],
    ['a 403 with no code', graph_error(403, '')],
    ['a 400', graph_error(400, 'invalidRequest')],
    ['a 409', graph_error(409, 'nameAlreadyExists')],
    ['a plain error', new Error('damaged content object')],
  ])('does not count %s', (_label, err) => {
    expect(is_restore_run_refusal(err)).toBe(false);
  });
});

describe('restore_write_failure', () => {
  it('throws an AuthError unchanged, also once a write was accepted', () => {
    const refusal = new AuthError('refused credentials');

    expect(() =>
      restore_write_failure('onedrive', new RestoreWriteRefusals(true), 'file', refusal),
    ).toThrow(refusal);
  });

  it('names the OneDrive write permission for a missing grant', () => {
    const thrown = capture(() =>
      restore_write_failure('onedrive', new RestoreWriteRefusals(), 'folder', ACCESS_DENIED),
    );

    expect(thrown).toBeInstanceOf(MissingGraphPermissionsError);
    expect(thrown).toMatchObject({ permissions: ['Files.ReadWrite.All'], status_code: 403 });
  });

  it('names the SharePoint write permission and the per-site grant for a missing grant', () => {
    const thrown = capture(() =>
      restore_write_failure('sharepoint', new RestoreWriteRefusals(), 'folder', ACCESS_DENIED),
    );

    expect(thrown).toMatchObject({ permissions: ['Sites.ReadWrite.All'] });
    expect((thrown as Error).message).toContain('Sites.Selected');
  });

  it.each(['file', 'folder'] as const)(
    'gives a %s its own refusal once a write was accepted (issue #1161)',
    (write) => {
      const failure = restore_write_failure(
        'sharepoint',
        new RestoreWriteRefusals(true),
        write,
        ACCESS_DENIED,
      );

      expect(failure).toMatchObject({ code: 'ATLAS_ACCESS_REFUSED', graph_code: 'accessDenied' });
    },
  );

  it('returns a failure of one file unchanged', () => {
    const failure = graph_error(403, 'notAllowed');

    expect(restore_write_failure('sharepoint', new RestoreWriteRefusals(), 'file', failure)).toBe(
      failure,
    );
  });
});

describe('folder_creator_noting_accepted', () => {
  it('notes a created folder as an accepted write', async () => {
    const refusals = new RestoreWriteRefusals();
    const creator = folder_creator_noting_accepted(
      { create_folder: vi.fn().mockResolvedValue('folder-1') },
      refusals,
    );

    await ensure_drive_folder_path(
      creator,
      { tenant_id: 't', owner_id: 'o', drive_id: 'd' },
      '/A',
      new Map(),
    );

    expect(restore_write_failure('onedrive', refusals, 'file', ACCESS_DENIED)).toMatchObject({
      code: 'ATLAS_ACCESS_REFUSED',
    });
  });
});

describe('ensure_drive_folder_path with a refused create', () => {
  function connector_failing_with(err: unknown): DriveFolderCreator {
    return { create_folder: vi.fn().mockRejectedValue(err) };
  }

  it('rethrows a missing grant instead of skipping the path', async () => {
    const refusal = graph_error(403, 'accessDenied');

    await expect(
      ensure_drive_folder_path(
        connector_failing_with(refusal),
        { tenant_id: 't', owner_id: 'o', drive_id: 'd' },
        '/A',
        new Map(),
      ),
    ).rejects.toBe(refusal);
  });

  it('still answers undefined for a folder that fails on its own', async () => {
    const failure = graph_error(400, 'invalidRequest');

    await expect(
      ensure_drive_folder_path(
        connector_failing_with(failure),
        { tenant_id: 't', owner_id: 'o', drive_id: 'd' },
        '/A',
        new Map(),
      ),
    ).resolves.toBeUndefined();
  });
});

/** The value `fn` throws. */
function capture(fn: () => void): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}
