import { describe, expect, it, vi } from 'vitest';
import { build_env, CHANNEL, root, TEAM, TENANT } from './backup.service-storage-harness';
import { message } from './thread-store-harness';

/** Issue #987: a Teams backup reports the Object Lock policy it applied, as drive backups do. */

const DAY_MS = 86_400_000;

function one_message_env() {
  return build_env(CHANNEL, {
    list_channel_messages_page: vi.fn(async () => ({ roots: [root(message('m1'))] })),
  });
}

describe('Teams backup Object Lock report (#987)', () => {
  it('records the requested and applied policy on the index and the result', async () => {
    const env = one_message_env();
    const before = Date.now();

    const result = await env.service.backup_team(TENANT, TEAM, {
      object_lock_request: { mode: 'COMPLIANCE', retention_days: 30 },
    });

    const object_lock = result.object_lock;
    expect(object_lock?.requested).toEqual({ mode: 'COMPLIANCE', retention_days: 30 });
    expect(object_lock?.effective.mode).toBe('COMPLIANCE');
    const retain_until = Date.parse(object_lock?.effective.retain_until ?? '');
    expect(retain_until).toBeGreaterThanOrEqual(before + 30 * DAY_MS - 1000);
    expect(result.snapshot?.object_lock).toEqual(object_lock);
    const { index } = await env.indexes.find_latest_readable(env.harness.ctx, TEAM);
    expect(index?.object_lock).toEqual(object_lock);
  });

  it('records no policy for a run that requested none', async () => {
    const env = one_message_env();

    const result = await env.service.backup_team(TENANT, TEAM);

    expect(result).not.toHaveProperty('object_lock');
    expect(result.snapshot).not.toHaveProperty('object_lock');
    const { index } = await env.indexes.find_latest_readable(env.harness.ctx, TEAM);
    expect(index).not.toHaveProperty('object_lock');
  });

  it('still reports the policy when the run changed nothing and wrote no index', async () => {
    const env = one_message_env();
    await env.service.backup_team(TENANT, TEAM);

    const result = await env.service.backup_team(TENANT, TEAM, {
      object_lock_request: { retention_days: 7 },
    });

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.snapshot_created).toBe(false);
    expect(result.object_lock).toMatchObject({
      requested: { mode: undefined, retention_days: 7 },
      effective: { mode: 'GOVERNANCE' },
    });
  });

  it('reads an index written without the field as having no policy', async () => {
    const env = one_message_env();
    await env.service.backup_team(TENANT, TEAM);

    const listing = await env.indexes.list_by_team(env.harness.ctx, TEAM);

    expect(listing.indexes).toHaveLength(1);
    expect(listing.indexes[0]?.object_lock).toBeUndefined();
  });
});
