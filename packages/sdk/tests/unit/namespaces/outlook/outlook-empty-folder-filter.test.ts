import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import { NotFoundError } from '@wisecom/atlas-types';
import { create_outlook_api } from '@/namespaces/outlook/outlook-api.factory';

const OWNER_ID = '9a1f4d2e-6b3c-4a5e-8d7f-2e3a4b5c6d7e';

let sync_mailbox: ReturnType<typeof vi.fn>;
let resolve_user: ReturnType<typeof vi.fn>;

function api() {
  const services: Record<string, unknown> = {
    BackupUseCase: { sync_mailbox },
    UserIdentityResolver: { resolve_user },
  };
  return create_outlook_api('tenant-1', {
    get: (token: symbol) => services[token.description!] ?? {},
  } as unknown as Container);
}

beforeEach(() => {
  sync_mailbox = vi.fn().mockResolvedValue({ snapshot: { id: 'snap-1' } });
  resolve_user = vi.fn().mockResolvedValue({ object_id: OWNER_ID });
});

/** An empty list used to count as no filter and back up the whole mailbox (issue #1213). */
describe('outlook.backup() with an empty folderFilter', () => {
  it('rejects before the mailbox email is resolved through Graph', async () => {
    const run = api().backup('john.doe@example.com', { folderFilter: [] });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow('omit it to back up every folder');
    expect(resolve_user).not.toHaveBeenCalled();
    expect(sync_mailbox).not.toHaveBeenCalled();
  });

  it.each([[undefined], [{}], [{ folderFilter: undefined }]])(
    'passes no filter to the backup for %j',
    async (options) => {
      await api().backup(OWNER_ID, options);

      expect(sync_mailbox.mock.calls[0]?.[2]?.folder_filter).toBeUndefined();
    },
  );
});
