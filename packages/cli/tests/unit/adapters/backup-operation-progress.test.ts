import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BackupProgressReporter,
  BackupSyncMode,
  BackupUseCase,
  SyncResult,
} from '@wisecom/atlas-types/ports/backup/use-case.port';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import type { InterruptGate } from '@/adapters/interrupt-gate';
import {
  OUTLOOK_INTERRUPT_MESSAGE,
  run_backup_with_cli_adapter,
} from '@/adapters/backup-operation.adapter';
import { BackupProgressLineReporter } from '@/ui/dashboards/backup-progress-line-reporter';
import { BackupProgressStore } from '@/ui/dashboards/backup-progress-store';
import { mount_live_view } from '@/ui/render';

vi.mock('@/ui/render', async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  mount_live_view: vi.fn(),
}));

const FOLDERS = [{ name: 'Inbox', total_items: 2 }];
const original_tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

let stdout: CapturedStdout;
let console_lines: string[];
let unmount: ReturnType<typeof vi.fn>;
let controller: AbortController;

function gate(): InterruptGate {
  controller = new AbortController();
  return {
    should_interrupt: () => false,
    abort_signal: controller.signal,
    dispose: () => undefined,
  };
}

function result(summary: Partial<SyncResult['summary']> = {}, stored = true): SyncResult {
  return {
    mode: 'incremental',
    interrupted: false,
    snapshot_stored: stored,
    summary: {
      stored: 7,
      deduplicated: 3,
      attachments_stored: 2,
      processed: 10,
      folder_errors: [],
      warnings: [],
      interrupted: false,
      completed_folder_count: 1,
      total_folder_count: 1,
      elapsed_ms: 2500,
      excluded_folders: [],
      reactions_not_captured: 0,
      ...summary,
    },
  } as unknown as SyncResult;
}

/** A backup that opens its progress reporter in `mode`, lets `during` act on it, then returns. */
function backup_in(
  mode: BackupSyncMode,
  outcome: SyncResult,
  during: (reporter: BackupProgressReporter) => void = () => undefined,
): BackupUseCase {
  return {
    sync_mailbox: async (_tenant, _mailbox, options) => {
      const reporter = options!.create_progress!(FOLDERS, mode);
      during(reporter);
      return outcome;
    },
  };
}

function set_tty(value: boolean): void {
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true });
}

const logged = (): string => console_lines.join('\n');

beforeEach(() => {
  unmount = vi.fn();
  vi.mocked(mount_live_view).mockReset();
  vi.mocked(mount_live_view).mockReturnValue({ unmount } as unknown as ReturnType<
    typeof mount_live_view
  >);
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  if (original_tty) Object.defineProperty(process.stdout, 'isTTY', original_tty);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
});

describe('run_backup_with_cli_adapter progress', () => {
  it.each([
    ['full', 'Full sync forced. Ignoring saved delta state'],
    ['incremental', 'Resuming incremental sync from saved delta state'],
    ['initial', 'No prior backup found. Running initial full sync'],
  ] as const)('announces a %s sync before the first folder', async (mode, line) => {
    set_tty(false);

    await run_backup_with_cli_adapter(backup_in(mode, result()), 't', 'm', {}, gate());

    expect(logged()).toContain(line);
  });

  it('reports with plain lines off a terminal and prints the run counters', async () => {
    set_tty(false);
    let reporter: BackupProgressReporter | undefined;

    await run_backup_with_cli_adapter(
      backup_in('incremental', result(), (opened) => (reporter = opened)),
      't',
      'm',
      {},
      gate(),
    );

    expect(reporter).toBeInstanceOf(BackupProgressLineReporter);
    expect(mount_live_view).not.toHaveBeenCalled();
    const text = stdout.text();
    expect(text).toContain('7 stored');
    expect(text).toContain('2.5s');
  });

  it('mounts a dashboard on a terminal, shows the stop message on Ctrl+C and unmounts once', async () => {
    set_tty(true);
    let store: BackupProgressStore | undefined;

    await run_backup_with_cli_adapter(
      backup_in('incremental', result(), (opened) => {
        store = opened as BackupProgressStore;
        controller.abort();
      }),
      't',
      'm',
      {},
      gate(),
    );

    expect(store).toBeInstanceOf(BackupProgressStore);
    expect(store?.get_snapshot().status_message).toBe(OUTLOOK_INTERRUPT_MESSAGE);
    expect(unmount).toHaveBeenCalledTimes(1);
  });

  it('unmounts the dashboard when the backup throws', async () => {
    set_tty(true);
    const failing: BackupUseCase = {
      sync_mailbox: async (_tenant, _mailbox, options) => {
        options!.create_progress!(FOLDERS, 'full');
        throw new Error('Graph unavailable');
      },
    };

    await expect(run_backup_with_cli_adapter(failing, 't', 'm', {}, gate())).rejects.toThrow(
      'Graph unavailable',
    );
    expect(unmount).toHaveBeenCalledTimes(1);
  });

  it('says how far an interrupted run got', async () => {
    set_tty(false);

    await run_backup_with_cli_adapter(
      backup_in(
        'incremental',
        result({
          interrupted: true,
          completed_folder_count: 1,
          total_folder_count: 4,
          processed: 9,
        }),
      ),
      't',
      'm',
      {},
      gate(),
    );

    expect(logged()).toContain('Interrupted -- progress saved (1/4 folders, 9 items)');
  });

  it('reports only the interruption when no folder was read', async () => {
    set_tty(false);

    await run_backup_with_cli_adapter(
      backup_in('incremental', result({}, false)),
      't',
      'm',
      {},
      gate(),
    );

    expect(logged()).toContain('Interrupted before any folder was read.');
    expect(stdout.text()).not.toContain('stored');
  });
});
