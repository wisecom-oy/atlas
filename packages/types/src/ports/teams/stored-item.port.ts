import type { TeamsGraphResource } from '@/domain/teams/manifest';

/** Which page of a channel's threads to read. */
export interface TeamsChannelPageOptions {
  /** `next_cursor` of the previous page. Omitted reads the first page. */
  readonly cursor?: string | undefined;
  /** Threads per page, 1 to 200. Defaults to 50. */
  readonly limit?: number | undefined;
}

/** A hosted content of a stored message version, readable with `read_hosted_content`. */
export interface TeamsStoredHostedInfo {
  readonly id: string;
  readonly content_type?: string | undefined;
}

/** One message as `save` writes it into `messages.json`. */
export interface TeamsStoredMessage {
  readonly id: string;
  /** Set when Teams reported the message deleted. */
  readonly deleted_at?: string | undefined;
  /** True when `message` is the last live version kept from before the deletion. */
  readonly kept_version: boolean;
  /** The Graph message, or its tombstone when no live version was kept. Keys are never converted. */
  readonly message: TeamsGraphResource;
  readonly hosted: readonly TeamsStoredHostedInfo[];
  /** Hosted content IDs the backup never captured for this version. */
  readonly hosted_missing: readonly string[];
}

/** A root message and its replies, oldest reply first. */
export interface TeamsStoredThread {
  readonly root_id: string;
  readonly deleted_at?: string | undefined;
  readonly root: TeamsStoredMessage;
  readonly replies: readonly TeamsStoredMessage[];
}

/** One page of a channel's threads in a snapshot, in a stable order by root message ID. */
export interface TeamsChannelPage {
  readonly snapshot_id: string;
  readonly channel_id: string;
  readonly threads: readonly TeamsStoredThread[];
  /** Pass as `cursor` to read the next page. Absent on the last page. */
  readonly next_cursor?: string | undefined;
}

/** One captured hosted content (inline image or file) of a stored message. */
export interface TeamsStoredHostedContent {
  readonly snapshot_id: string;
  readonly channel_id: string;
  readonly message_id: string;
  readonly hosted_content_id: string;
  readonly content_type?: string | undefined;
  readonly content: Buffer;
}
