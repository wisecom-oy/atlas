const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decode_entity(entity: string, body: string): string {
  if (body.startsWith('#x') || body.startsWith('#X')) {
    return code_point(Number.parseInt(body.slice(2), 16)) ?? entity;
  }
  if (body.startsWith('#')) return code_point(Number.parseInt(body.slice(1), 10)) ?? entity;
  return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
}

function code_point(value: number): string | undefined {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : undefined;
}

/**
 * Plain text from an event's HTML body, for the iCalendar `DESCRIPTION` every client shows. Block
 * ends become line breaks, other tags and `style` or `script` contents are dropped. The result is
 * only ever written as an escaped text value, never interpreted as markup.
 */
export function html_to_text(html: string): string {
  return html
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|table)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, body: string) => decode_entity(entity, body))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
