import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderStatus, MailboxStatusResult } from '@wisecom/atlas-types';
import { print_mailbox_status } from '@/commands/outlook/mailbox-status-report';

/**
 * Pins `outlook status` output line for line: the folder table Ink writes to stdout and the lines
 * the logger prints, in order. Outlook shares its presenter with Calendar and Contacts status, and
 * this test keeps that sharing from changing what an Outlook user sees.
 */

function folder(folder_name: string, overrides: Partial<FolderStatus> = {}): FolderStatus {
  return {
    folder_id: `id-${folder_name}`,
    folder_name,
    has_backup: true,
    pending_new: 0,
    pending_removed: 0,
    pending_capped: false,
    is_up_to_date: true,
    ...overrides,
  };
}

function result(
  folders: FolderStatus[],
  overrides: Partial<MailboxStatusResult> = {},
): MailboxStatusResult {
  return {
    owner_id: 'owner',
    last_backup_at: new Date('2026-08-01T10:00:00Z'),
    last_snapshot_id: 'snap-1',
    total_folders: folders.length,
    folders,
    is_up_to_date: folders.every((f) => f.is_up_to_date),
    total_pending_changes: folders.reduce((sum, f) => sum + f.pending_new + f.pending_removed, 0),
    pending_capped: folders.some((f) => f.pending_capped),
    ...overrides,
  };
}

/**
 * Everything the presenter printed: stdout writes and console lines, tagged and in call order.
 * Colour codes are stripped, so a run that forces colour compares the same text.
 */
function record_output(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const original_write = process.stdout.write;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
    // A coloured cell keeps its column padding, so trailing spaces go too.
    const text = stripVTControlCharacters(String(chunk)).replace(/ +$/gm, '');
    if (text !== '') lines.push(`stdout:${text}`);
    (rest.find((arg) => typeof arg === 'function') as (() => void) | undefined)?.();
    return true;
  }) as typeof process.stdout.write;
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(`${level}:${stripVTControlCharacters(args.join(' '))}`);
    });
  }
  return { lines, restore: () => (process.stdout.write = original_write) };
}

describe('outlook status output', () => {
  let output: ReturnType<typeof record_output>;
  beforeEach(() => {
    output = record_output();
  });
  afterEach(() => {
    output.restore();
    vi.restoreAllMocks();
  });

  it('prints the verdict alone under an all-green table', async () => {
    await print_mailbox_status(result([folder('Inbox'), folder('Sent Items')]));

    expect(output.lines).toEqual([
      'log:[*] Last backup: 2026-08-01 10:00 (snap-1)\n',
      [
        'stdout:Folder      Status      Pending',
        '----------  ----------  -------',
        'Inbox       up-to-date  0',
        'Sent Items  up-to-date  0',
        '',
      ].join('\n'),
      'log:[+] Mailbox is up to date -- no pending changes.',
    ]);
  });

  it('prints changed, capped, never backed up and failed folders, truncating a long name', async () => {
    await print_mailbox_status(
      result(
        [
          folder('Inbox', { pending_new: 3, pending_removed: 1, is_up_to_date: false }),
          folder('Projects/Customer Archive/2026/Quarter Three', {
            pending_new: 250,
            pending_capped: true,
            is_up_to_date: false,
          }),
          folder('Drafts', { has_backup: false, is_up_to_date: false }),
          folder('Junk Email', {
            is_up_to_date: false,
            peek_error: 'ThrottledError: retry budget exhausted',
          }),
        ],
        { total_folders: 5 },
      ),
    );

    expect(output.lines).toEqual([
      'log:[*] Last backup: 2026-08-01 10:00 (snap-1)\n',
      [
        'stdout:Folder                      Status           Pending',
        '--------------------------  ---------------  -------',
        'Inbox                       4 change(s)      4',
        'Projects/Customer Archive~  250+ change(s)   250+',
        'Drafts                      never backed up  -',
        'Junk Email                  peek failed      ?',
        '',
      ].join('\n'),
      'warn:[!] Junk Email: ThrottledError: retry budget exhausted',
      'log:[*] Overall: 254+ pending change(s), 1 folder(s) never backed up, 1 folder(s) could not be checked across 5 folder(s)',
    ]);
  });

  it('says which folders a capped read left unfinished without a change (issue #1141)', async () => {
    await print_mailbox_status(
      result([
        folder('Inbox', { pending_new: 2, is_up_to_date: false }),
        folder('Projects', { pending_capped: true, is_up_to_date: false }),
      ]),
    );

    expect(output.lines).toEqual([
      'log:[*] Last backup: 2026-08-01 10:00 (snap-1)\n',
      [
        'stdout:Folder    Status             Pending',
        '--------  -----------------  -------',
        'Inbox     2 change(s)        2',
        'Projects  not fully checked  0+',
        '',
      ].join('\n'),
      'log:[*] Overall: 2+ pending change(s), 1 folder(s) not fully checked across 2 folder(s)',
    ]);
  });

  it('gives a verdict when a capped read is all there is to report (issue #1141)', async () => {
    await print_mailbox_status(
      result([folder('Inbox', { pending_capped: true, is_up_to_date: false })]),
    );

    expect(output.lines.at(-1)).toBe(
      'log:[*] Overall: 1 folder(s) not fully checked across 1 folder(s)',
    );
  });

  it('says that a folder whose sync link expired is read in full next (issue #1212)', async () => {
    await print_mailbox_status(
      result([
        folder('Inbox'),
        folder('Emptied', { checkpoint_expired: true, is_up_to_date: false }),
      ]),
    );

    expect(output.lines).toEqual([
      'log:[*] Last backup: 2026-08-01 10:00 (snap-1)\n',
      [
        'stdout:Folder   Status                                    Pending',
        '-------  ----------------------------------------  -------',
        'Inbox    up-to-date                                0',
        'Emptied  checkpoint expired, full re-read pending  0',
        '',
      ].join('\n'),
      'log:[*] Overall: 1 folder(s) with an expired checkpoint across 2 folder(s)',
    ]);
  });

  it('warns when the mailbox has no previous backup', async () => {
    await print_mailbox_status(
      result([folder('Inbox', { has_backup: false, is_up_to_date: false })], {
        last_backup_at: undefined,
        last_snapshot_id: undefined,
      }),
    );

    expect(output.lines).toEqual([
      'warn:[!] No previous backup found for this mailbox.\n',
      [
        'stdout:Folder  Status           Pending',
        '------  ---------------  -------',
        'Inbox   never backed up  -',
        '',
      ].join('\n'),
      'log:[*] Overall: 1 folder(s) never backed up across 1 folder(s)',
    ]);
  });

  it('names an unknown snapshot id after the last backup time', async () => {
    await print_mailbox_status(
      result([folder('Inbox', { pending_new: 2, is_up_to_date: false })], {
        last_snapshot_id: undefined,
      }),
    );

    expect(output.lines).toEqual([
      'log:[*] Last backup: 2026-08-01 10:00 (unknown)\n',
      [
        'stdout:Folder  Status       Pending',
        '------  -----------  -------',
        'Inbox   2 change(s)  2',
        '',
      ].join('\n'),
      'log:[*] Overall: 2 pending change(s) across 1 folder(s)',
    ]);
  });
});
