import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  IDENTITY_REGISTRY_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  type IdentityRegistry,
  type IdentityRegistryEntry,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { InMemoryIdentityRegistryRepository } from '@wisecom/atlas-types/testing/in-memory-identity-registry';
import { register_list_users_command } from '@/commands/tenant/list-users.command';

const READONLY_CONTEXT = { tenant_id: 'tenant-1', readonly: true };

let create_readonly: ReturnType<typeof vi.fn>;
let stdout: CapturedStdout;
let console_lines: string[];

function user(email: string, status: IdentityRegistryEntry['status']): IdentityRegistryEntry {
  return {
    object_id: `id-${email.split('@')[0]}`,
    email,
    display_name: `Name ${email.split('@')[0]}`,
    registered_at: '2026-03-04T05:06:07Z',
    status,
  };
}

function run(registry: IdentityRegistry | undefined, ...args: string[]): Promise<Command> {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue({ create_readonly });
  container
    .bind(IDENTITY_REGISTRY_REPOSITORY_TOKEN)
    .toConstantValue(new InMemoryIdentityRegistryRepository(registry));
  const program = new Command().exitOverride();
  register_list_users_command(program, () => container);
  return program.parseAsync(['list-users', ...args], { from: 'user' });
}

beforeEach(() => {
  create_readonly = vi.fn().mockResolvedValue(READONLY_CONTEXT);
  console_lines = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    console_lines.push(args.join(' '));
  });
  stdout = capture_stdout({ columns: 160 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
});

describe('atlas list-users', () => {
  it('lists active users sorted by address with counts for both states', async () => {
    await run({
      tenant_id: 'tenant-1',
      entries: [
        user('zed@example.com', 'active'),
        user('amy@example.com', 'active'),
        user('old@example.com', 'recycled'),
      ],
    });

    expect(create_readonly).toHaveBeenCalledWith('tenant-1');
    const text = stdout.text();
    expect(text).toContain('Tenant: tenant-1');
    expect(text).toMatch(/Active:\s+2/);
    expect(text).toMatch(/Recycled:\s+1/);
    expect(text.indexOf('amy@example.com')).toBeLessThan(text.indexOf('zed@example.com'));
    expect(text).toContain('Recycled (use object_id to access these backups):');
    expect(text).toMatch(/old@example\.com\s+id-old\s+Name old\s+2026-03-04/);
  });

  it('omits the recycled section when no user has been recycled', async () => {
    await run({ tenant_id: 'tenant-1', entries: [user('amy@example.com', 'active')] });

    expect(stdout.text()).not.toContain('Recycled (use object_id');
  });

  it('reads the registry of the tenant given by -t', async () => {
    await run(undefined, '-t', 'tenant-2');

    expect(create_readonly).toHaveBeenCalledWith('tenant-2');
  });

  it('explains how to populate an absent or empty registry', async () => {
    await run(undefined);
    await run({ tenant_id: 'tenant-1', entries: [] });

    const hints = console_lines.filter((line) => line.includes('No users registered yet.'));
    expect(hints).toHaveLength(2);
    expect(stdout.text()).toContain('Identity Registry');
  });
});
