import { vi } from 'vitest';
import type {
  BackupProgressReporter,
  DeltaSyncResult,
  MailboxConnector,
  MailMessage,
  TenantContext,
} from '@wisecom/atlas-types';
import type { FolderSyncParams } from '@/services/backup/folder-sync-executor';

/** A promise the test settles by hand, to hold a read or a write in flight. */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: Error): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every promise that is ready to continue do so, without advancing any timer. */
export async function settle_pending_work(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

/** A message whose MIME, as `mime_of` returns it, is unique to its id. */
export function page_message(message_id: string): MailMessage {
  const raw = Buffer.from(`{"id":"${message_id}"}`);
  return {
    message_id,
    folder_id: 'folder-1',
    subject: `Subject ${message_id}`,
    received_at: new Date('2026-08-17T00:00:00.000Z'),
    from: { address: 'john.doe@example.com' },
    size_bytes: raw.length,
    raw_body: raw,
    has_attachments: false,
  };
}

export function page_messages(count: number, prefix = 'msg'): MailMessage[] {
  return Array.from({ length: count }, (_, index) => page_message(`${prefix}-${index + 1}`));
}

export function mime_of(message_id: string): Buffer {
  return Buffer.from(`Subject: ${message_id}\r\n\r\nbody of ${message_id}\r\n`);
}

/** A finished delta round with no messages of its own: the pages were streamed. */
export function streamed_round(delta_link = 'https://delta/next'): DeltaSyncResult {
  return { messages: [], removed_ids: [], delta_link, delta_reset: false };
}

export function make_progress(): BackupProgressReporter {
  return {
    set_status: vi.fn(),
    mark_active: vi.fn(),
    update_active: vi.fn(),
    update_paging: vi.fn(),
    mark_done: vi.fn(),
    mark_all_pending_interrupted: vi.fn(),
    mark_error: vi.fn(),
    update_total: vi.fn(),
    finish: vi.fn(),
  } as unknown as BackupProgressReporter;
}

/** The parameters of one folder sync, with only what the test varies passed in. */
export function folder_sync_params(
  ctx: TenantContext,
  connector: Partial<MailboxConnector>,
  overrides: Partial<FolderSyncParams> = {},
): FolderSyncParams {
  return {
    ctx,
    connector: connector as MailboxConnector,
    tenant_id: 'tenant-1',
    owner_id: 'owner-1',
    folder_id: 'folder-1',
    folder_index: 0,
    folder_total: 10,
    global_total: 10,
    global_processed_before: 0,
    sync_start: Date.now(),
    progress: make_progress(),
    is_interrupted: () => false,
    is_hard_stopped: () => false,
    operation_control: {},
    previous_manifest_entries: 0,
    ...overrides,
  };
}
