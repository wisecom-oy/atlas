import { html_to_text } from '@wisecom/atlas-core';

/**
 * Readable text for fields of a stored Microsoft Graph payload. Stored payloads are untyped JSON,
 * so every reader here accepts `unknown` and falls back to an empty string or a placeholder
 * instead of trusting a shape.
 */

/** The value when it is a string, else an empty string. */
export function read_string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The value as a record when it is a non-array object, else undefined. */
export function read_record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** Formats a Graph `{ name, address }` email address as `Name <address>`, or the address alone. */
export function format_email_address(value: unknown): string {
  const email = read_record(value);
  if (!email) return '';
  const name = read_string(email['name']);
  const address = read_string(email['address']);
  return name && name !== address ? `${name} <${address}>` : address;
}

/** Formats a Graph recipient, `{ emailAddress: { name, address } }`. */
export function format_recipient(recipient: unknown): string {
  return format_email_address(read_record(recipient)?.['emailAddress']) || '(unknown)';
}

/** Formats an array of Graph recipients, comma separated; empty when there are none. */
export function format_recipients(recipients: unknown): string {
  if (!Array.isArray(recipients) || recipients.length === 0) return '';
  return recipients.map((r) => format_recipient(r)).join(', ');
}

/**
 * The text of a Graph `itemBody`, with HTML converted to text for reading. Any object, an array
 * included, counts as a body, so one without `content` reads as empty, not missing.
 */
export function format_item_body(body: unknown): string {
  if (!body || typeof body !== 'object') return '(no body)';
  const record = body as Record<string, unknown>;

  const content = read_string(record['content']);
  if (!content) return '(empty body)';

  if (read_string(record['contentType']).toLowerCase() === 'html') {
    return html_to_text(content);
  }
  return content;
}
