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
  const name = body.toLowerCase();
  return Object.hasOwn(NAMED_ENTITIES, name) ? (NAMED_ENTITIES[name] ?? entity) : entity;
}

function code_point(value: number): string | undefined {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : undefined;
}

/**
 * Plain text from an event's HTML body, for the iCalendar `DESCRIPTION` every client shows. Block
 * ends become line breaks, other tags and `style` or `script` contents are dropped. The result is
 * written only as an iCalendar TEXT value (`escape_text_value`), which does not escape `<`.
 *
 * A readability conversion, not an HTML sanitiser: entities are decoded after the tags are
 * stripped, so `&lt;script&gt;` in the body comes out as literal `<script>` text by design, and
 * the same event carries the original HTML body unchanged in `X-ALT-DESC`. Never pass the output
 * to an HTML sink. CodeQL's `js/incomplete-multi-character-sanitization` on `strip_markup` is a
 * false positive for these reasons.
 */
export function html_to_text(html: string): string {
  return strip_markup(html)
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, body: string) => decode_entity(entity, body))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Drops every tag, repeating until nothing changes, so a tag split by another one, such as
 * `<scr<b>ipt>`, does not reassemble into tag text in the description once the inner one is
 * removed.
 */
function strip_markup(html: string): string {
  let text = html;
  let previous: string;
  do {
    previous = text;
    text = text
      .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|table)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, '');
  } while (text !== previous);
  return text;
}
