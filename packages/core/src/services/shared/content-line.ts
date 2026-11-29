/**
 * Content lines as vCard (RFC 2425, RFC 6350) and iCalendar (RFC 5545) write them. Both formats
 * share the rules: lines end in CRLF, a line longer than 75 octets continues on the next line after
 * a single space, and a text value escapes backslash, comma, semicolon and line breaks.
 */

const MAX_LINE_OCTETS = 75;

/** Escapes a TEXT value so commas, semicolons and line breaks read back as data. */
export function escape_text_value(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Splits one content line into lines of at most 75 octets, each continuation starting with a
 * space. Splits fall between characters, never inside a UTF-8 sequence.
 */
export function fold_content_line(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= MAX_LINE_OCTETS) return line;
  const lines: string[] = [];
  let current = '';
  let current_octets = 0;
  // A continuation line spends one octet on its leading space.
  let limit = MAX_LINE_OCTETS;
  for (const char of line) {
    const octets = Buffer.byteLength(char, 'utf8');
    if (current_octets + octets > limit) {
      lines.push(current);
      current = '';
      current_octets = 0;
      limit = MAX_LINE_OCTETS - 1;
    }
    current += char;
    current_octets += octets;
  }
  lines.push(current);
  return lines.join('\r\n ');
}

/** Joins content lines into a document, folding each and ending every line with CRLF. */
export function join_content_lines(lines: readonly string[]): string {
  return lines.map((line) => `${fold_content_line(line)}\r\n`).join('');
}
