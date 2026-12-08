import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  STORAGE_USAGE_USE_CASE_TOKEN,
  type StorageUsage,
  type StorageUsageTotals,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { register_stats_command } from '@/commands/stats/stats.command';
import { print_storage_usage } from '@/commands/stats/storage.view';

function totals(current_bytes: number): StorageUsageTotals {
  return {
    current: { objects: 2, bytes: current_bytes },
    noncurrent: { objects: 1, bytes: 100 },
    delete_markers: 4,
    staging: { objects: 0, bytes: 0 },
    incomplete_uploads: { objects: 1, bytes: 50 },
  };
}

function usage(overrides: Partial<StorageUsage> = {}): StorageUsage {
  return {
    started_at: '2026-05-01T00:00:00Z',
    measured_at: '2026-05-01T00:01:00Z',
    complete: true,
    versions_visible: true,
    incomplete_uploads_visible: true,
    list_requests: 3,
    stored_bytes: 2000,
    totals: totals(1850),
    by_workload: { outlook: totals(1850) },
    ...overrides,
  };
}

let stdout: CapturedStdout;

beforeEach(() => {
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
});

describe('print_storage_usage', () => {
  it('lists each measured workload and reports a complete run', async () => {
    await print_storage_usage(usage(), 20);

    const text = stdout.text();
    expect(text).toContain('By workload');
    expect(text).toContain('outlook');
    expect(text).toMatch(/Delete markers:\s+4/);
    expect(text).toMatch(/Complete:\s+yes/);
    expect(text).not.toContain('By owner');
    expect(text).not.toContain('--continue');
  });

  it('prints the deduplication ratio when logical bytes are known and the total is exact', async () => {
    await print_storage_usage(usage({ logical_bytes_referenced: 5000 }), 20);

    expect(stdout.text()).toMatch(/Logical \/ stored:\s+2\.50x/);
  });

  it('marks figures the credentials could not list instead of printing zero', async () => {
    await print_storage_usage(
      usage({
        versions_visible: false,
        incomplete_uploads_visible: false,
        logical_bytes_referenced: 5000,
      }),
      20,
    );

    const text = stdout.text();
    expect(text).toMatch(/Stored:\s+at least/);
    expect(text).toMatch(/Noncurrent:\s+not visible to these credentials/);
    expect(text).toMatch(/Incomplete uploads:\s+not visible to these credentials/);
    expect(text).toContain('n/a');
    expect(text).toContain('>=');
    expect(text).toContain('Logical referenced');
    expect(text).not.toContain('Logical / stored');
  });

  it('shows the top owners and a dash for an owner without an id', async () => {
    await print_storage_usage(
      usage({
        by_owner: [
          { workload: 'onedrive', owner_id: 'owner-a', totals: totals(10) },
          { workload: 'meta', owner_id: '', totals: totals(5) },
          { workload: 'onedrive', owner_id: 'owner-c', totals: totals(1) },
        ],
      }),
      2,
    );

    const text = stdout.text();
    expect(text).toContain('By owner');
    expect(text).toContain('onedrive/owner-a');
    expect(text).toContain('meta/-');
    expect(text).not.toContain('owner-c');
  });

  it('prints the continuation token when the measurement stopped early', async () => {
    await print_storage_usage(usage({ complete: false, continuation_token: 'token-1' }), 20);

    const text = stdout.text();
    expect(text).toMatch(/Complete:\s+no/);
    expect(text).toContain('Stopped early');
    expect(text).toContain('--continue token-1');
  });
});

describe('atlas stats storage', () => {
  function run_with(measure: ReturnType<typeof vi.fn>, ...args: string[]): Promise<Command> {
    const container = new Container();
    container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
    container
      .bind(STORAGE_USAGE_USE_CASE_TOKEN)
      .toConstantValue({ measure_storage_usage: measure });
    const program = new Command().exitOverride();
    register_stats_command(program, () => container);
    return program.parseAsync(['node', 'atlas', 'stats', ...args]);
  }

  it('passes the breakdown, continuation token and request cap to the measurement', async () => {
    const measure = vi.fn().mockResolvedValue(usage());

    await run_with(
      measure,
      'storage',
      '--by',
      'owner',
      '--continue',
      'token-1',
      '--max-requests',
      '5',
    );

    expect(measure).toHaveBeenCalledWith('tenant-1', {
      breakdown: 'owner',
      continuation_token: 'token-1',
      max_list_requests: 5,
    });
    expect(stdout.text()).toContain('Storage Usage');
  });

  it('prints the raw usage as JSON for the tenant given by -t', async () => {
    const measure = vi.fn().mockResolvedValue(usage());
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line);
    });

    await run_with(measure, '-t', 'tenant-2', 'storage', '--json');

    expect(measure).toHaveBeenCalledWith(
      'tenant-2',
      expect.objectContaining({ breakdown: 'workload' }),
    );
    expect(JSON.parse(logged.join('\n'))).toEqual(usage());
  });

  it('rejects a fractional --max-requests before measuring', async () => {
    const measure = vi.fn();

    await expect(run_with(measure, 'storage', '--max-requests', '1.5')).rejects.toThrow(
      '--max-requests must be a positive integer, got "1.5"',
    );
    expect(measure).not.toHaveBeenCalled();
  });

  it('rethrows a failure without a resume hint when there is no continuation token', async () => {
    const failure = new Error('Access Denied');
    const measure = vi.fn().mockRejectedValue(failure);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(run_with(measure, 'storage')).rejects.toBe(failure);
    expect(errors).not.toHaveBeenCalled();
  });
});
