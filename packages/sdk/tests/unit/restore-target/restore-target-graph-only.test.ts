import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Container } from 'inversify';
import { NotFoundError } from '@wisecom/atlas-types';
import { create_outlook_api } from '@/namespaces/outlook/outlook-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_onedrive_api } from '@/namespaces/onedrive/onedrive-api.factory';
import { rethrow_target_not_found } from '@/restore-target/restore-target-lookup';

const TENANT_ID = 'tenant-1';
const SOURCE_ID = '00000000-0000-0000-0000-00000000000a';
const TARGET_ID = '00000000-0000-0000-0000-00000000000b';
const TARGET_EMAIL = 'jane.doe@example.com';

let graph: { resolve_user: ReturnType<typeof vi.fn> };
let registry_backed: { resolve_user: ReturnType<typeof vi.fn> };
let use_case: Record<string, ReturnType<typeof vi.fn>>;

function container(): Container {
  const services: Record<string, unknown> = {
    GraphIdentityResolver: graph,
    UserIdentityResolver: registry_backed,
    RestoreUseCase: use_case,
    ContactsRestoreUseCase: use_case,
    CalendarRestoreUseCase: use_case,
    OneDriveRestoreUseCase: use_case,
  };
  return {
    get: (token: symbol) => services[token.description!] ?? {},
    isBound: (token: symbol) => token.description! in services,
  } as unknown as Container;
}

/** Each workload's restore into `TARGET_EMAIL`, and where its use case receives the target. */
const RESTORES = [
  {
    name: 'outlook.restore',
    run: () =>
      create_outlook_api(TENANT_ID, container()).restore('snap-1', { targetMailbox: TARGET_EMAIL }),
    method: 'restore_snapshot',
    field: 'target_mailbox',
  },
  {
    name: 'contacts.restore',
    run: () =>
      create_contacts_api(TENANT_ID, container()).restore(SOURCE_ID, {
        snapshotId: 'snap-1',
        targetMailboxId: TARGET_EMAIL,
      }),
    method: 'restore_contacts',
    field: 'target_mailbox_id',
  },
  {
    name: 'calendar.restore',
    run: () =>
      create_calendar_api(TENANT_ID, container()).restore(SOURCE_ID, {
        snapshotId: 'snap-1',
        targetMailboxId: TARGET_EMAIL,
      }),
    method: 'restore_calendar',
    field: 'target_mailbox_id',
  },
  {
    name: 'onedrive.restore',
    run: () =>
      create_onedrive_api(TENANT_ID, container()).restore(SOURCE_ID, {
        snapshotId: 'snap-1',
        targetOwnerId: TARGET_EMAIL,
      }),
    method: 'restore_onedrive',
    field: 'target_owner_id',
  },
];

beforeEach(() => {
  graph = { resolve_user: vi.fn().mockResolvedValue({ object_id: TARGET_ID }) };
  registry_backed = { resolve_user: vi.fn().mockResolvedValue({ object_id: 'stale-registry-id' }) };
  const resolved = vi.fn().mockResolvedValue({ snapshot_id: 'snap-1' });
  use_case = {
    restore_snapshot: resolved,
    restore_contacts: resolved,
    restore_calendar: resolved,
    restore_onedrive: resolved,
  };
});

/** Issue #1059: a same-tenant restore target resolves the way the CLI's --target does. */
describe.each(RESTORES)('$name same-tenant target', ({ run, method, field }) => {
  it('is looked up through Graph alone, never the identity registry', async () => {
    await run();

    expect(graph.resolve_user).toHaveBeenCalledWith(TENANT_ID, TARGET_EMAIL, {
      purpose: 'microsoft_365',
    });
    expect(registry_backed.resolve_user).not.toHaveBeenCalled();
    expect(use_case[method]!.mock.calls[0]![2]).toMatchObject({ [field]: TARGET_ID });
  });

  it('rejects with NotFoundError naming the target when Graph answers 404', async () => {
    graph.resolve_user.mockRejectedValue(
      Object.assign(new Error('Request_ResourceNotFound'), { statusCode: 404 }),
    );

    const result = run();

    await expect(result).rejects.toBeInstanceOf(NotFoundError);
    await expect(result).rejects.toThrow(`"${TARGET_EMAIL}"`);
    expect(use_case[method]).not.toHaveBeenCalled();
  });
});

describe('outlook.restoreMailbox source and target', () => {
  it('resolves the source email through the registry-backed resolver and the target through Graph', async () => {
    const SOURCE_EMAIL = 'john.doe@example.com';
    registry_backed.resolve_user.mockResolvedValue({ object_id: SOURCE_ID });
    use_case.restore_mailbox = vi.fn().mockResolvedValue({ snapshot_id: 'mailbox' });

    await create_outlook_api(TENANT_ID, container()).restoreMailbox(SOURCE_EMAIL, {
      targetMailbox: TARGET_EMAIL,
    });

    expect(registry_backed.resolve_user).toHaveBeenCalledWith(TENANT_ID, SOURCE_EMAIL, {
      purpose: 'microsoft_365',
    });
    expect(registry_backed.resolve_user).not.toHaveBeenCalledWith(
      TENANT_ID,
      TARGET_EMAIL,
      expect.anything(),
    );
    expect(graph.resolve_user).toHaveBeenCalledTimes(1);
    expect(graph.resolve_user).toHaveBeenCalledWith(TENANT_ID, TARGET_EMAIL, {
      purpose: 'microsoft_365',
    });
    expect(use_case.restore_mailbox).toHaveBeenCalledWith(
      TENANT_ID,
      SOURCE_ID,
      expect.objectContaining({ target_mailbox: TARGET_ID }),
    );
  });
});

describe('rethrow_target_not_found', () => {
  it("rewraps a resolver's own NotFoundError as the restore target's", async () => {
    const lookup = () => Promise.reject(new NotFoundError('Cannot resolve "x"'));

    await expect(rethrow_target_not_found('x', 'mailbox', lookup)).rejects.toThrow(
      'Restore target mailbox "x" was not found',
    );
  });

  it('passes a refusal through unchanged', async () => {
    const denied = Object.assign(new Error('Authorization_RequestDenied'), { statusCode: 403 });

    await expect(rethrow_target_not_found('x', 'site', () => Promise.reject(denied))).rejects.toBe(
      denied,
    );
  });
});
