import { logger } from '@wisecom/atlas-core';
import type { TeamsChannelPage, TeamsStoredMessage, TeamsStoredThread } from '@wisecom/atlas-types';
import { format_item_body, read_record, read_string } from '@/commands/shared/graph-field-format';

const REPLY_INDENT = '    ';

/**
 * Prints one page of a channel's stored threads: each root message, then its replies indented,
 * oldest first. Written with `console.log` rather than Ink so long message bodies are not
 * re-wrapped to the terminal width.
 */
export function print_channel_page(page: TeamsChannelPage): void {
  logger.info(
    `Channel ${page.channel_id} in snapshot ${page.snapshot_id}: ` +
      `${page.threads.length} thread(s) on this page`,
  );
  for (const thread of page.threads) print_thread(thread);
}

function print_thread(thread: TeamsStoredThread): void {
  console.log('');
  print_message(thread.root, '');
  for (const reply of thread.replies) print_message(reply, REPLY_INDENT);
}

/** Prints a message's heading line, subject, body text, and hosted content counts. */
function print_message(stored: TeamsStoredMessage, indent: string): void {
  console.log(`${indent}${message_heading(stored)}`);
  const subject = read_string(stored.message['subject']);
  if (subject) console.log(`${indent}  Subject: ${subject}`);
  for (const line of message_text(stored).split('\n')) console.log(`${indent}  ${line}`);
  const hosted = hosted_summary(stored);
  if (hosted) console.log(`${indent}  ${hosted}`);
}

/** When the message was posted, who posted it, and whether Teams reported it deleted. */
function message_heading(stored: TeamsStoredMessage): string {
  const posted = read_string(stored.message['createdDateTime']) || '(no date)';
  const parts = [posted, message_author(stored.message)];
  if (stored.deleted_at !== undefined) {
    parts.push(
      stored.kept_version
        ? `[deleted ${stored.deleted_at}, last version kept]`
        : `[deleted ${stored.deleted_at}]`,
    );
  }
  return parts.join('  ');
}

/** The display name of the user, application, or device that posted the message. */
function message_author(message: TeamsStoredMessage['message']): string {
  const from = read_record(message['from']);
  const sender =
    read_record(from?.['user']) ??
    read_record(from?.['application']) ??
    read_record(from?.['device']);
  return read_string(sender?.['displayName']) || '(unknown sender)';
}

/** The message body as text; a deleted message with no kept version has only its tombstone. */
function message_text(stored: TeamsStoredMessage): string {
  if (stored.deleted_at !== undefined && !stored.kept_version) return '(message deleted)';
  return format_item_body(stored.message['body']).trim();
}

/** How many hosted contents the message has stored, and how many the backup never captured. */
function hosted_summary(stored: TeamsStoredMessage): string {
  const parts: string[] = [];
  if (stored.hosted.length > 0) parts.push(`${stored.hosted.length} hosted content(s) stored`);
  if (stored.hosted_missing.length > 0) {
    parts.push(`${stored.hosted_missing.length} not captured`);
  }
  return parts.length === 0 ? '' : `[${parts.join(', ')}]`;
}
