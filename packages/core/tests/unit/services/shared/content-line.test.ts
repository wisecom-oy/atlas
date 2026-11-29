import { describe, expect, it } from 'vitest';
import {
  escape_text_value,
  fold_content_line,
  join_content_lines,
} from '@/services/shared/content-line';

describe('escape_text_value', () => {
  it('escapes backslash, semicolon, comma and every kind of line break', () => {
    expect(escape_text_value('a\\b;c,d\r\ne\nf\rg')).toBe('a\\\\b\\;c\\,d\\ne\\nf\\ng');
  });
});

describe('fold_content_line', () => {
  it('leaves a line of 75 octets as it is', () => {
    const line = 'X'.repeat(75);
    expect(fold_content_line(line)).toBe(line);
  });

  it('continues a longer line after CRLF and a space, each physical line at most 75 octets', () => {
    const folded = fold_content_line(`NOTE:${'a'.repeat(200)}`);
    const lines = folded.split('\r\n');
    expect(lines.every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
    expect(lines.slice(1).every((line) => line.startsWith(' '))).toBe(true);
    expect(lines.map((line, index) => (index === 0 ? line : line.slice(1))).join('')).toBe(
      `NOTE:${'a'.repeat(200)}`,
    );
  });

  it('never splits a multi-byte character across lines', () => {
    const value = `SUMMARY:${'ä€😀'.repeat(40)}`;
    const lines = fold_content_line(value).split('\r\n');
    expect(lines.every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
    // A split sequence would decode to U+FFFD.
    expect(lines.some((line) => line.includes('�'))).toBe(false);
    expect(lines.map((line, index) => (index === 0 ? line : line.slice(1))).join('')).toBe(value);
  });
});

describe('join_content_lines', () => {
  it('ends every line with CRLF', () => {
    expect(join_content_lines(['BEGIN:X', 'END:X'])).toBe('BEGIN:X\r\nEND:X\r\n');
  });
});
