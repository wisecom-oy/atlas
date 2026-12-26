import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  StorageUnavailableError,
  type AttachmentEntry,
  type ManifestEntry,
  type OperationProgressEvent,
  type TransferProgressReporter,
} from '@wisecom/atlas-types';
import {
  make_restore_harness,
  make_restore_manifest,
  type RestoreHarness,
} from './restore.service.fixtures';

/**
 * Issue #1230: a storage failure ends an Outlook restore at the read that met it, and the message
 * that read belongs to is never created. Damage and Microsoft Graph failures stay the item's own.
 */

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);

/** What the SDK raises when a connection breaks after the response headers, and what Graph does. */
function dropped_connection(): Error {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
}

/** An S3 answer that is an error, as the SDK raises it after its own retries. */
function s3_answer(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

let harness: RestoreHarness;
let objects: Record<string, Buffer>;
let failures: Record<string, () => Error>;
let warnings: string[];

/** Stores plaintext the way the harness decrypts it, and returns its key and checksum. */
function store(storage_key: string, content: string): { storage_key: string; checksum: string } {
  objects[storage_key] = Buffer.from(`E${content}`);
  return { storage_key, checksum: createHash('sha256').update(content).digest('hex') };
}

function attachment(name: string): AttachmentEntry {
  return {
    attachment_id: name,
    name,
    content_type: 'application/pdf',
    size_bytes: name.length,
    is_inline: false,
    ...store(`attachments/${name}`, name),
  };
}

/** A message stored as Graph JSON, whose attachments are objects of their own. */
function message(object_id: string, attachments: string[] = [], folder_id = 'f1'): ManifestEntry {
  const content = JSON.stringify({ subject: object_id, parentFolderId: folder_id });
  return {
    object_id,
    size_bytes: content.length,
    subject: object_id,
    folder_id,
    ...store(`data/${object_id}`, content),
    ...(attachments.length > 0 && { attachments: attachments.map(attachment) }),
  };
}

function hold(entries: ManifestEntry[]): void {
  const manifest = make_restore_manifest(entries);
  vi.mocked(harness.mock_manifests.find_by_snapshot).mockResolvedValue(manifest);
  vi.mocked(harness.mock_manifests.list_by_owner).mockResolvedValue([manifest]);
}

/** The subjects of the messages created in the mailbox. */
function created(): unknown[] {
  return vi
    .mocked(harness.mock_restore.create_message)
    .mock.calls.map(([, , payload]) => (payload as Record<string, unknown>)['subject']);
}

const restore_snapshot = (options = {}): Promise<unknown> =>
  harness.service.restore_snapshot('test-tenant', 'snap-1', options);

beforeEach(() => {
  harness = make_restore_harness();
  objects = {};
  failures = {};
  warnings = [];
  vi.mocked(harness.mock_context.storage.get).mockImplementation(async (key) => {
    const failure = failures[key];
    if (failure) throw failure();
    return objects[key] ?? Promise.reject(s3_answer('NoSuchKey', 404));
  });
  vi.spyOn(logger, 'warn').mockImplementation((text) => void warnings.push(text));
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Outlook restore when storage fails (issue #1230)', () => {
  it.each([
    ['the message itself', 'data/second'],
    ['its first attachment', 'attachments/a.pdf'],
    ['a later attachment', 'attachments/b.pdf'],
  ])('stops before it creates the message when %s cannot be read', async (_what, key) => {
    hold([message('first'), message('second', ['a.pdf', 'b.pdf']), message('third', [], 'f2')]);
    failures[key] = (): Error => UNREACHABLE;

    await expect(restore_snapshot()).rejects.toBe(UNREACHABLE);

    expect(created()).toEqual(['first']);
    expect(harness.mock_restore.add_attachment).not.toHaveBeenCalled();
    expect(warnings).toContain(
      'Outlook restore stopped after 1 message(s) restored: the backup storage could not be read.',
    );
    expect(harness.owner_leases.held()).toBe(0);
  });

  it('stops a mailbox restore the same way', async () => {
    hold([message('first'), message('second', ['a.pdf']), message('third')]);
    failures['attachments/a.pdf'] = (): Error => UNREACHABLE;

    await expect(harness.service.restore_mailbox('test-tenant', 'user@test.com')).rejects.toBe(
      UNREACHABLE,
    );

    expect(created()).toHaveLength(1);
  });

  it('rejects a single-message restore and creates no message', async () => {
    hold([message('first', ['a.pdf'])]);
    failures['attachments/a.pdf'] = (): Error => UNREACHABLE;

    await expect(restore_snapshot({ message_ref: 'first' })).rejects.toBe(UNREACHABLE);

    expect(created()).toEqual([]);
    expect(warnings).toContain(
      'Outlook restore stopped after 0 message(s) restored: the backup storage could not be read.',
    );
  });

  it('names storage when the connection breaks while an object is read', async () => {
    hold([message('first', ['a.pdf'])]);
    failures['attachments/a.pdf'] = dropped_connection;

    await expect(restore_snapshot()).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it.each([401, 403, 503])('ends on an S3 %i with the S3 error', async (status) => {
    hold([message('first'), message('second'), message('third')]);
    failures['data/second'] = (): Error => s3_answer('Refused', status);

    await expect(restore_snapshot()).rejects.toMatchObject({
      name: 'Refused',
      $metadata: { httpStatusCode: status },
    });
    expect(created()).toEqual(['first']);
  });

  it('closes the dashboard with what was restored', async () => {
    hold([message('first'), message('second')]);
    failures['data/second'] = (): Error => UNREACHABLE;
    const dashboard = {
      mark_active: vi.fn(),
      update_active: vi.fn(),
      update_total: vi.fn(),
      mark_done: vi.fn(),
      mark_all_pending_interrupted: vi.fn(),
      finish: vi.fn(),
    };

    await restore_snapshot({
      create_progress: () => dashboard as unknown as TransferProgressReporter,
    }).catch(() => undefined);

    expect(dashboard.mark_all_pending_interrupted).toHaveBeenCalled();
    expect(dashboard.finish).toHaveBeenCalledWith(1);
  });

  it.each([
    ['snapshot', {}],
    ['single-message', { message_ref: 'first' }],
  ])('reports Ctrl+C during a %s read as an interrupt', async (_scope, selection) => {
    hold([message('first', ['a.pdf']), message('second')]);
    const controller = new AbortController();
    failures['attachments/a.pdf'] = (): Error => {
      controller.abort(new Error('Run interrupted by Ctrl+C'));
      return UNREACHABLE;
    };
    const phases: string[] = [];

    const result = await restore_snapshot({
      ...selection,
      abort_signal: controller.signal,
      on_progress: (event: OperationProgressEvent) => void phases.push(event.phase),
    });

    expect(result).toMatchObject({ interrupted: true, restored_count: 0, errors: [] });
    expect(created()).toEqual([]);
    expect(phases.at(-1)).toBe('interrupted');
  });

  it('reads no further attachment once the run is cancelled', async () => {
    hold([message('first', ['a.pdf', 'b.pdf'])]);
    const controller = new AbortController();
    vi.mocked(harness.mock_context.storage.get).mockImplementation(async (key) => {
      if (key === 'attachments/a.pdf') controller.abort(new Error('Run interrupted by Ctrl+C'));
      return objects[key]!;
    });

    const result = await restore_snapshot({ abort_signal: controller.signal });

    expect(result).toMatchObject({ interrupted: true, restored_count: 0 });
    expect(harness.mock_context.storage.get).not.toHaveBeenCalledWith('attachments/b.pdf');
    expect(created()).toEqual([]);
  });
});

describe('Outlook restore of a damaged object', () => {
  it('fails only the message that is missing', async () => {
    hold([message('first'), message('second'), message('third')]);
    delete objects['data/second'];

    const result = await restore_snapshot();

    expect(result).toMatchObject({ restored_count: 2, error_count: 1 });
    expect(created()).toEqual(['first', 'third']);
  });

  it.each([
    ['missing', (): void => void delete objects['attachments/a.pdf']],
    ['altered', (): void => void (objects['attachments/a.pdf'] = Buffer.from('Eother'))],
    [
      'refused by the S3 checksum check',
      (): void => {
        failures['attachments/a.pdf'] = (): Error =>
          new Error(
            'Checksum mismatch: expected "a" but received "b" in response header "x-amz-checksum-crc32".',
          );
      },
    ],
  ])('restores the message without the attachment that is %s', async (_what, damage) => {
    hold([message('first', ['a.pdf', 'b.pdf'])]);
    damage();

    const result = await restore_snapshot();

    expect(result).toMatchObject({
      restored_count: 1,
      attachment_count: 1,
      attachment_error_count: 1,
      errors: [expect.stringMatching(/^first: a\.pdf: /)],
      verification_warnings: ['first: 1 of 2 attachments restored'],
    });
  });

  it('keeps a missing object of a single-message restore a 404', async () => {
    hold([message('first')]);
    delete objects['data/first'];

    await expect(restore_snapshot({ message_ref: 'first' })).rejects.toMatchObject({
      name: 'NoSuchKey',
      $metadata: { httpStatusCode: 404 },
    });
  });
});

describe('Outlook restore when Microsoft Graph drops the connection', () => {
  it('fails only the message or the attachment', async () => {
    hold([message('first', ['a.pdf', 'b.pdf']), message('second'), message('third')]);
    vi.mocked(harness.mock_restore.add_attachment).mockRejectedValueOnce(dropped_connection());
    vi.mocked(harness.mock_restore.create_message)
      .mockResolvedValueOnce('new-1')
      .mockRejectedValueOnce(dropped_connection());

    const result = await restore_snapshot();

    expect(result).toMatchObject({
      restored_count: 2,
      errors: expect.arrayContaining(['first: a.pdf: aborted', 'second: aborted']),
    });
  });
});
