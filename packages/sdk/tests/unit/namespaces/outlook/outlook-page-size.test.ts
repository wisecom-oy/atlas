import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Container } from 'inversify';
import { ConfigError } from '@wisecom/atlas-types';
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

/** Graph's mail delta takes `odata.maxpagesize` from 1 to 100 (issue #1055). */
describe('outlook.backup() pageSize', () => {
  it.each([1, 10, 100])('passes %i through to the backup', async (page_size) => {
    await api().backup(OWNER_ID, { pageSize: page_size });

    expect(sync_mailbox.mock.calls[0]?.[2]).toMatchObject({ page_size });
  });

  it('leaves pageSize unset when the caller does not give it', async () => {
    await api().backup(OWNER_ID, { forceFull: true });

    expect(sync_mailbox.mock.calls[0]?.[2]).not.toHaveProperty('page_size');
  });

  it.each([0, -5, 101, 500, 2.5, Number.NaN, '10'])(
    'rejects %s with ConfigError before any Graph call',
    async (page_size) => {
      const run = api().backup('john.doe@example.com', { pageSize: page_size as number });

      await expect(run).rejects.toBeInstanceOf(ConfigError);
      await expect(run).rejects.toThrow(/outlook\.backup\(\) requires pageSize/);
      expect(resolve_user).not.toHaveBeenCalled();
      expect(sync_mailbox).not.toHaveBeenCalled();
    },
  );
});
