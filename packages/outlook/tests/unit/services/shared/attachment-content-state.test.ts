import { describe, it, expect } from 'vitest';
import { attachment_content_state } from '@/services/shared/attachment-content-state';

describe('attachment_content_state (issue #1073)', () => {
  it('reads an attachment with a storage key as stored', () => {
    expect(attachment_content_state({ storage_key: 'attachments/m/k', size_bytes: 9 })).toBe(
      'stored',
    );
  });

  it('reads a zero-byte attachment with no key as empty', () => {
    expect(attachment_content_state({ storage_key: '', size_bytes: 0 })).toBe('empty');
  });

  it('reads an attachment marked content_missing as missing, whatever its size', () => {
    expect(
      attachment_content_state({ storage_key: '', size_bytes: 0, content_missing: true }),
    ).toBe('missing');
    expect(
      attachment_content_state({ storage_key: '', size_bytes: 500, content_missing: true }),
    ).toBe('missing');
  });

  it('reads an older entry with a size and no key as missing', () => {
    expect(attachment_content_state({ storage_key: '', size_bytes: 10_000_000 })).toBe('missing');
  });
});
