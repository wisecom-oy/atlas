import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import type { TeamsRootChange } from '@wisecom/atlas-types';
import type { RetentionRig } from '@wisecom/atlas-types/testing/retention-extension/retention-rig';
import { RETENTION_SCENARIOS } from '@wisecom/atlas-types/testing/retention-extension/retention-scenarios';
import { build_env, CHANNEL, root, TEAM, TENANT } from './backup.service-storage-harness';
import { message } from './thread-store-harness';

function teams_retention_rig(): RetentionRig {
  const roots = new Map<string, TeamsRootChange>();
  const pending = new Set<string>();
  let changes = 0;
  const taken = (): TeamsRootChange[] => {
    const items = [...pending].map((item) => roots.get(item)!);
    pending.clear();
    return items;
  };
  const env = build_env(CHANNEL, {
    list_channel_messages_page: vi.fn(async () => {
      pending.clear();
      return { roots: [...roots.values()] };
    }),
    fetch_root_message_delta: vi.fn(async () => ({
      roots: taken(),
      delta_link: `link-${changes}`,
    })),
  } as never);
  return {
    bucket: env.harness,
    is_chain: false,
    is_content: (key) => key.startsWith('teams/data/'),
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: (item) => {
      const content = `${item} ${++changes}`;
      const modified_at = new Date().toISOString();
      const body = { contentType: 'html', content };
      roots.set(item, root(message(item, { body, lastModifiedDateTime: modified_at })));
      pending.add(item);
    },
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(1000);
      const result = await env.service.backup_team(TENANT, TEAM, options);
      const { healthy, errors } = result.summary;
      return { healthy, errors, report: result.retention_extension };
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a Teams backup that extends retention (issue #1214)', () => {
  it.each(RETENTION_SCENARIOS)('$name', ({ run }) => run(teams_retention_rig()));
});
