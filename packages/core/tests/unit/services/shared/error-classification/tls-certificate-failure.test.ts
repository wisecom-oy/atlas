import { describe, expect, it } from 'vitest';
import { is_tls_certificate_failure } from '@/services/shared/error-classification/tls-certificate-failure';

/** What undici rejects with for a failed TLS handshake: `fetch failed`, the TLS error as cause. */
function fetch_failure(code: string): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error('certificate did not verify'), { code }),
  });
}

describe('is_tls_certificate_failure (issue #899)', () => {
  it.each([
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'CERT_HAS_EXPIRED',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ])('recognises %s on the cause of a fetch failure', (code) => {
    expect(is_tls_certificate_failure(fetch_failure(code))).toBe(true);
  });

  it('finds the code under further wrappers', () => {
    const wrapped = new Error('Graph unavailable', {
      cause: new Error('transport', { cause: fetch_failure('CERT_HAS_EXPIRED') }),
    });
    expect(is_tls_certificate_failure(wrapped)).toBe(true);
  });

  it.each(['ECONNRESET', 'ENOTFOUND', 'UND_ERR_SOCKET', 'EPROTO'])(
    'leaves %s to the network classifiers',
    (code) => {
      expect(is_tls_certificate_failure(fetch_failure(code))).toBe(false);
    },
  );

  it('ignores a certificate code quoted only in a message', () => {
    expect(is_tls_certificate_failure(new Error('CERT_HAS_EXPIRED'))).toBe(false);
  });

  it('stops following a cause chain that loops, and ignores non-objects', () => {
    const looped: { cause?: unknown } = {};
    looped.cause = looped;
    expect(is_tls_certificate_failure(looped)).toBe(false);
    expect(is_tls_certificate_failure('CERT_HAS_EXPIRED')).toBe(false);
    expect(is_tls_certificate_failure(undefined)).toBe(false);
  });
});
