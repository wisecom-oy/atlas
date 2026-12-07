import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { TransferProgressLineReporter } from '@/ui/dashboards/transfer-progress-line-reporter';
import { BackupProgressLineReporter } from '@/ui/dashboards/backup-progress-line-reporter';

const FOLDERS = [
  { name: 'Inbox', total_items: 10 },
  { name: 'Empty', total_items: 0 },
  { name: 'Archive', total_items: 4 },
];

let log: MockInstance<typeof console.log>;

beforeEach(() => {
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TransferProgressLineReporter', () => {
  it('prints one line per finished folder with the verb and attachment count', () => {
    const reporter = new TransferProgressLineReporter(FOLDERS, 'saved');

    reporter.mark_done(0, 9, 2);
    reporter.mark_done(1, 0, 0);
    reporter.mark_done(2, 4, 0);

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '  [ok] Inbox -- 9 saved, 2 att',
      '  [--] Empty -- 0 items -- skipped',
      '  [ok] Archive -- 4 saved',
    ]);
  });

  it('prints nothing for progress ticks, only for a finished folder', () => {
    const reporter = new TransferProgressLineReporter(FOLDERS, 'restored');

    reporter.mark_active(0);
    reporter.update_active(0, {
      transferred: 3,
      attachments: 0,
      rate: 1,
      eta_seconds: 7,
    });
    reporter.update_total(3, 14, 1, 11);
    reporter.finish(14);

    expect(log).not.toHaveBeenCalled();
  });

  it('marks only the folders still open as interrupted', () => {
    const reporter = new TransferProgressLineReporter(FOLDERS, 'restored');

    reporter.mark_done(0, 10, 0);
    reporter.mark_error(2, 'Graph 503');
    reporter.mark_all_pending_interrupted();

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '  [ok] Inbox -- 10 restored',
      '  [!!] Archive -- ERROR: Graph 503',
      '  [~~] Empty -- interrupted',
    ]);
  });

  it('ignores an index that names no folder', () => {
    const reporter = new TransferProgressLineReporter(FOLDERS, 'saved');

    reporter.mark_done(7, 1, 0);
    reporter.mark_error(7, 'lost');

    expect(log).not.toHaveBeenCalled();
  });

  it('announces the archive finalization step', () => {
    new TransferProgressLineReporter(FOLDERS, 'saved').show_finalizing();

    expect(log).toHaveBeenCalledWith('  Finalizing archive...');
  });
});

describe('BackupProgressLineReporter', () => {
  it('prints an up-to-date line for a folder the delta found unchanged', () => {
    const reporter = new BackupProgressLineReporter(FOLDERS);

    reporter.mark_synced(0);
    reporter.mark_all_pending_interrupted();

    expect(log).toHaveBeenCalledWith('  [==] Inbox -- up to date');
    expect(log).not.toHaveBeenCalledWith('  [~~] Inbox -- interrupted');
  });

  it('uses the corrected total when a folder held items but none needed storing', () => {
    const reporter = new BackupProgressLineReporter(FOLDERS);

    reporter.set_row_total(1, 6);
    reporter.mark_done(1, 0, 0, 0);

    expect(log).toHaveBeenCalledWith('  [==] Empty -- 6 items -- up to date');
  });

  it('prints nothing for status, paging and total updates', () => {
    const reporter = new BackupProgressLineReporter(FOLDERS);

    reporter.set_status('Listing folders');
    reporter.mark_active(0);
    reporter.update_paging(0, 50, 10, 4);
    reporter.update_total(5, 14, 2, 4);
    reporter.finish(14);

    expect(log).not.toHaveBeenCalled();
  });

  it('ignores an index that names no folder', () => {
    const reporter = new BackupProgressLineReporter(FOLDERS);

    reporter.update_active(9, 1, 1, 1);
    reporter.set_row_total(9, 1);
    reporter.mark_synced(9);
    reporter.mark_done(9, 1, 0, 0);
    reporter.mark_error(9, 'lost');

    expect(log).not.toHaveBeenCalled();
  });
});
