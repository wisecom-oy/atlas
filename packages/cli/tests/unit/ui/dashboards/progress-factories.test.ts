import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount_live_view } from '@/ui/render';
import { create_backup_progress } from '@/ui/dashboards/backup-progress-factory';
import { create_transfer_progress } from '@/ui/dashboards/transfer-progress-factory';
import { BackupProgressLineReporter } from '@/ui/dashboards/backup-progress-line-reporter';
import { BackupProgressStore } from '@/ui/dashboards/backup-progress-store';
import { TransferProgressLineReporter } from '@/ui/dashboards/transfer-progress-line-reporter';
import { TransferProgressStore } from '@/ui/dashboards/transfer-progress-store';

vi.mock('@/ui/render', () => ({
  render_static_view: vi.fn(async () => undefined),
  mount_live_view: vi.fn(),
}));

const FOLDERS = [
  { name: 'Inbox', total_items: 3 },
  { name: 'Sent', total_items: 2 },
];

const original_tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
let unmount: ReturnType<typeof vi.fn>;

function set_tty(value: boolean): void {
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true });
}

beforeEach(() => {
  unmount = vi.fn();
  vi.mocked(mount_live_view).mockReset();
  vi.mocked(mount_live_view).mockReturnValue({ unmount } as unknown as ReturnType<
    typeof mount_live_view
  >);
});

afterEach(() => {
  if (original_tty) Object.defineProperty(process.stdout, 'isTTY', original_tty);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
});

describe('create_backup_progress', () => {
  it('logs plain lines instead of mounting a dashboard when stdout is not a terminal', () => {
    set_tty(false);

    const reporter = create_backup_progress()(FOLDERS);

    expect(reporter).toBeInstanceOf(BackupProgressLineReporter);
    expect(mount_live_view).not.toHaveBeenCalled();
  });

  it('mounts a live dashboard on a terminal and unmounts it once, on finish', () => {
    set_tty(true);

    const reporter = create_backup_progress({
      rate: 'calendars/s',
      extra: 'attachments',
      row_noun: 'calendar',
    })(FOLDERS);
    reporter.finish(5);
    reporter.finish(5);

    expect(reporter).toBeInstanceOf(BackupProgressStore);
    expect(mount_live_view).toHaveBeenCalledTimes(1);
    expect(unmount).toHaveBeenCalledTimes(1);
    expect((reporter as BackupProgressStore).get_snapshot().global_processed).toBe(5);
  });
});

describe('create_transfer_progress', () => {
  it('logs plain lines with the given verb when stdout is not a terminal', () => {
    set_tty(false);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const reporter = create_transfer_progress('restored')(FOLDERS);
    reporter.mark_done(0, 3, 0);

    expect(reporter).toBeInstanceOf(TransferProgressLineReporter);
    expect(log).toHaveBeenCalledWith('  [ok] Inbox -- 3 restored');
    expect(mount_live_view).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('mounts a live dashboard on a terminal and unmounts it once, on finish', () => {
    set_tty(true);

    const reporter = create_transfer_progress('saved')(FOLDERS);
    reporter.finish(5);
    reporter.finish();

    expect(reporter).toBeInstanceOf(TransferProgressStore);
    expect(mount_live_view).toHaveBeenCalledTimes(1);
    expect(unmount).toHaveBeenCalledTimes(1);
    expect((reporter as TransferProgressStore).get_snapshot().global_total).toBe(5);
  });
});
