import { read_stored_item } from '@wisecom/atlas-core/services/shared/stored-objects/stored-item-read';
import {
  NotFoundError,
  type TeamsChannelShard,
  type TeamsMessageRef,
  type TeamsStoredHostedContent,
  type TenantContext,
} from '@wisecom/atlas-types';
import { shown_message_version } from '@/services/shared/message-version';

/** The shard's ref for a message, root or reply, or `NotFoundError` when the channel lacks it. */
function find_message_ref(
  shard: TeamsChannelShard,
  snapshot_id: string,
  message_id: string,
): TeamsMessageRef {
  if (Object.hasOwn(shard.threads, message_id)) {
    const thread = shard.threads[message_id];
    if (thread !== undefined) return thread.root;
  }
  for (const thread of Object.values(shard.threads)) {
    if (Object.hasOwn(thread.replies, message_id)) {
      const reply = thread.replies[message_id];
      if (reply !== undefined) return reply;
    }
  }
  throw new NotFoundError(
    `Message ${message_id} not found in channel ${shard.channel_id} of Teams snapshot ${snapshot_id}`,
  );
}

/**
 * Reads one hosted content of the message version a reader is shown, the same version
 * `read_channel_page` returns. Content the backup never captured is `NotFoundError` and says so.
 */
export async function read_stored_hosted_content(
  ctx: TenantContext,
  shard: TeamsChannelShard,
  snapshot_id: string,
  message_id: string,
  hosted_content_id: string,
): Promise<TeamsStoredHostedContent> {
  const version = shown_message_version(find_message_ref(shard, snapshot_id, message_id));
  const hosted = Object.hasOwn(version.hosted, hosted_content_id)
    ? version.hosted[hosted_content_id]
    : undefined;
  if (hosted === undefined) {
    const reason = version.hosted_missing.includes(hosted_content_id)
      ? 'was not captured by the backup'
      : 'not found';
    throw new NotFoundError(
      `Hosted content ${hosted_content_id} of message ${message_id} ${reason}`,
    );
  }
  return {
    snapshot_id,
    channel_id: shard.channel_id,
    message_id,
    hosted_content_id,
    content_type: hosted.content_type,
    content: await read_stored_item(ctx, hosted.storage_key, hosted.checksum),
  };
}
