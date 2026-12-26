/**
 * Issue #1168: OneDrive and SharePoint share one Graph client but check their read grant in
 * different ways, and a 423 means a locked site or drive only when the call addressed all of it.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  rethrow_enumeration_denial,
  type DenialBinding,
} from '@/backup/error-classification/enumeration-access-denial';
import type { DriveGraphClient } from '@/backup/download/graph-item-content';

const CLIENT = (): DriveGraphClient => ({}) as DriveGraphClient;
const DENIED = { statusCode: 403, code: 'accessDenied' };
const LOCKED = { statusCode: 423, code: 'resourceLocked' };

function binding(workload: 'onedrive' | 'sharepoint', holds: boolean): DenialBinding {
  return {
    workload,
    read_permissions: ['Sites.Read.All'],
    verify_read_grant: {
      holds_grant: vi.fn(async () => holds),
      also_refused: '',
      explanation: `${workload} explanation`,
    },
  };
}

describe('rethrow_enumeration_denial', () => {
  it('does not answer one provider with the grant check of another', async () => {
    const client = CLIENT();
    const refused = rethrow_enumeration_denial(binding('sharepoint', true), client, DENIED, {
      label: 'site s1',
    });
    await expect(refused).rejects.toMatchObject({ code: 'ATLAS_ACCESS_REFUSED' });

    const missing = rethrow_enumeration_denial(binding('onedrive', false), client, DENIED, {
      label: 'owner o1',
    });
    await expect(missing).rejects.toMatchObject({ code: 'ATLAS_AUTH_DENIED' });
  });

  it('checks the grant once per client for one provider', async () => {
    const client = CLIENT();
    const sharepoint = binding('sharepoint', true);
    for (const label of ['site s1', 'site s2']) {
      await expect(
        rethrow_enumeration_denial(sharepoint, client, DENIED, { label }),
      ).rejects.toThrow('sharepoint explanation');
    }

    expect(sharepoint.verify_read_grant?.holds_grant).toHaveBeenCalledTimes(1);
  });

  it('reports a 423 as locked or archived without checking the grant', async () => {
    const sharepoint = binding('sharepoint', true);

    await expect(
      rethrow_enumeration_denial(sharepoint, CLIENT(), LOCKED, { label: 'site s1', site_id: 's1' }),
    ).rejects.toMatchObject({
      reason: 'locked_or_archived',
      site_id: 's1',
      status_code: 423,
      graph_code: 'resourceLocked',
      cause: LOCKED,
    });
    expect(sharepoint.verify_read_grant?.holds_grant).not.toHaveBeenCalled();
  });

  it('leaves the 423 of one item to the caller', async () => {
    await expect(
      rethrow_enumeration_denial(binding('sharepoint', true), CLIENT(), LOCKED, {
        label: 'item i1',
        is_item: true,
      }),
    ).resolves.toBeUndefined();
  });
});
