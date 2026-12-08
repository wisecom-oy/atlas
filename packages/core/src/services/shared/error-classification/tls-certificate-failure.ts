/**
 * Recognises a TLS connection refused because the server's certificate did not verify (issue #899).
 *
 * Node reports these with OpenSSL's verification result as the error `code`, on the socket error
 * that `fetch` keeps as `cause`. The certificate answers the same way on every attempt: an
 * intercepting proxy, a missing CA bundle or an expired certificate needs a person, so a retry
 * loop spending its budget on it only delays the report.
 */

/** OpenSSL certificate verification results, as Node names them, plus Node's own host check. */
const TLS_CERTIFICATE_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
  'CERT_SIGNATURE_FAILURE',
  'CERT_NOT_YET_VALID',
  'CERT_HAS_EXPIRED',
  'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'ERROR_IN_CERT_NOT_AFTER_FIELD',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_CHAIN_TOO_LONG',
  'CERT_REVOKED',
  'INVALID_CA',
  'PATH_LENGTH_EXCEEDED',
  'INVALID_PURPOSE',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'HOSTNAME_MISMATCH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** True when the error or any error on its `cause` chain carries a certificate verification code. */
export function is_tls_certificate_failure(err: unknown): boolean {
  const seen = new Set<object>();
  let current = err;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && TLS_CERTIFICATE_CODES.has(code)) return true;
    current = cause;
  }
  return false;
}
