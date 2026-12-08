import { ConcurrencySemaphore } from '@wisecom/atlas-core/services/shared/graph-traffic/concurrency-semaphore';
import { read_stored_json_object } from '@wisecom/atlas-core/services/shared/stored-objects/stored-item-read';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import {
  UnreadableObjectsError,
  type TeamsGraphResource,
  type TeamsMessageRef,
  type TeamsStoredMessage,
  type TeamsStoredThread,
  type TeamsThread,
  type TenantContext,
} from '@wisecom/atlas-types';
import { shown_message_version } from '@/services/shared/message-version';

/** Messages read at once for one page; enough to hide storage latency, few enough to stay polite. */
const MESSAGE_READ_CONCURRENCY = 8;

/** The threads of a page that could be read, and the keys of the messages that could not. */
export interface ReadThreads {
  readonly threads: TeamsStoredThread[];
  readonly unreadable_keys: string[];
}

/** One message to read: its ID and the ref the shard holds for it. */
interface MessageTask {
  readonly id: string;
  readonly ref: TeamsMessageRef;
}

/**
 * Reads every message of the given threads. A damaged root leaves its thread out and a damaged
 * reply leaves out the reply, as `save` does; both keys are returned so the caller can name them.
 * Any other failure, such as storage being unreachable, rejects once every read has settled.
 */
export async function read_threads(
  ctx: TenantContext,
  threads: readonly (readonly [string, TeamsThread])[],
): Promise<ReadThreads> {
  const semaphore = new ConcurrencySemaphore(MESSAGE_READ_CONCURRENCY);
  const read = async (task: MessageTask): Promise<TeamsStoredMessage> => {
    await semaphore.acquire();
    try {
      return await read_message(ctx, task);
    } finally {
      semaphore.release();
    }
  };
  const settled = await Promise.all(
    threads.map(async ([root_id, thread]) => {
      const tasks = [
        { id: root_id, ref: thread.root },
        ...Object.entries(thread.replies).map(([id, ref]) => ({ id, ref })),
      ];
      return { root_id, thread, results: await Promise.allSettled(tasks.map(read)) };
    }),
  );
  const unreadable_keys: string[] = [];
  const read_messages = (
    results: PromiseSettledResult<TeamsStoredMessage>[],
  ): TeamsStoredMessage[] =>
    results.flatMap((result) => {
      if (result.status === 'fulfilled') return [result.value];
      if (!(result.reason instanceof UnreadableObjectsError)) throw result.reason;
      append_all(unreadable_keys, result.reason.unreadable_keys);
      return [];
    });
  const stored: TeamsStoredThread[] = [];
  for (const { root_id, thread, results } of settled) {
    const [root_result, ...reply_results] = results;
    const [root] = read_messages(root_result === undefined ? [] : [root_result]);
    const replies = read_messages(reply_results).sort(by_created_then_id);
    if (root === undefined) continue;
    stored.push({ root_id, deleted_at: thread.deleted_at, root, replies });
  }
  return { threads: stored, unreadable_keys };
}

async function read_message(ctx: TenantContext, task: MessageTask): Promise<TeamsStoredMessage> {
  const version = shown_message_version(task.ref);
  const message = (await read_stored_json_object(
    ctx,
    version.blob.storage_key,
    version.blob.checksum,
  )) as TeamsGraphResource;
  return {
    id: task.id,
    deleted_at: task.ref.deleted_at,
    kept_version: version.kept_version,
    message,
    hosted: Object.entries(version.hosted).map(([id, hosted]) => ({
      id,
      content_type: hosted.content_type,
    })),
    hosted_missing: version.hosted_missing,
  };
}

/** Replies oldest first by Graph `createdDateTime`, then by ID so the order is total. */
function by_created_then_id(a: TeamsStoredMessage, b: TeamsStoredMessage): number {
  const created = (message: TeamsStoredMessage): string =>
    typeof message.message.createdDateTime === 'string' ? message.message.createdDateTime : '';
  const by_created = created(a).localeCompare(created(b));
  return by_created !== 0 ? by_created : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
