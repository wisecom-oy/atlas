import { S3ServiceException } from '@aws-sdk/client-s3';
import { describe, it, expect } from 'vitest';
import {
  is_backend_mode_rejection,
  is_bulk_delete_unsupported,
  names_object_lock,
} from '@/adapters/error-classification/s3-error-classifier';

function s3_error(name: string, message: string, status?: number): S3ServiceException {
  const metadata = status !== undefined ? { httpStatusCode: status } : {};
  const err = new S3ServiceException({ name, $fault: 'client', $metadata: metadata });
  err.message = message;
  return err;
}

describe('s3-error-classifier', () => {
  describe('is_backend_mode_rejection (issue #640)', () => {
    it('does not treat a generic InvalidArgument as a mode rejection', () => {
      const err = s3_error('InvalidArgument', 'Request parameters are not acceptable');
      expect(is_backend_mode_rejection(err, 'GOVERNANCE')).toBe(false);
    });

    it('does not treat a generic InvalidRequest as a mode rejection', () => {
      const err = s3_error('InvalidRequest', 'bad request');
      expect(is_backend_mode_rejection(err, 'COMPLIANCE')).toBe(false);
    });

    it('treats a rejection that names Object Lock as a mode rejection', () => {
      const err = s3_error('InvalidArgument', 'Object Lock mode is not supported');
      expect(is_backend_mode_rejection(err, 'COMPLIANCE')).toBe(true);
    });

    it('returns false without a mode', () => {
      const err = s3_error('InvalidArgument', 'Object Lock mode is not supported');
      expect(is_backend_mode_rejection(err)).toBe(false);
    });

    it('returns false for errors that are not S3 service exceptions', () => {
      const err = Object.assign(new Error('Object Lock mode is not supported'), {
        name: 'InvalidArgument',
      });
      expect(is_backend_mode_rejection(err, 'GOVERNANCE')).toBe(false);
    });
  });

  describe('names_object_lock', () => {
    it('matches the spaced and unspaced Object Lock wording', () => {
      expect(names_object_lock(s3_error('X', 'Object Lock refused'))).toBe(true);
      expect(names_object_lock(s3_error('ObjectLockConfigurationNotFoundError', ''))).toBe(true);
    });

    it('rejects errors without Object Lock wording', () => {
      expect(names_object_lock(s3_error('InvalidArgument', 'bad request'))).toBe(false);
      expect(names_object_lock('Object Lock')).toBe(false);
    });
  });

  describe('is_bulk_delete_unsupported (issue #922)', () => {
    it.each([
      [
        'NotImplemented',
        'A header you provided implies functionality that is not implemented',
        501,
      ],
      ['MethodNotAllowed', 'The specified method is not allowed', 405],
      ['MissingContentMD5', 'Missing required header for this request: Content-MD5', 400],
      ['InvalidDigest', 'The Content-MD5 you specified is not valid', 400],
      ['BadDigest', 'The Content-MD5 you specified did not match', 400],
      ['InvalidRequest', 'Missing required header for this request: Content-Md5', 400],
      ['InvalidArgument', 'Unsupported checksum header x-amz-checksum-crc32', 400],
      ['UnknownError', 'gateway', 501],
    ])('falls back on %s (%s)', (name, message, status) => {
      expect(is_bulk_delete_unsupported(s3_error(name, message, status))).toBe(true);
    });

    it.each([
      ['AccessDenied', 'Access Denied', 403],
      ['InternalError', 'We encountered an internal error', 500],
      ['SlowDown', 'Please reduce your request rate', 503],
      ['InvalidRequest', 'Malformed XML', 400],
    ])('propagates %s (%s)', (name, message, status) => {
      expect(is_bulk_delete_unsupported(s3_error(name, message, status))).toBe(false);
    });

    it('ignores a value that is not an error', () => {
      expect(is_bulk_delete_unsupported('NotImplemented')).toBe(false);
    });
  });
});
