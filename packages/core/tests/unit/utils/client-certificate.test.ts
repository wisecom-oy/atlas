import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError } from '@wisecom/atlas-types';
import { create_self_signed_certificate } from '@wisecom/atlas-types/testing/self-signed-certificate';
import {
  describe_client_certificate,
  parse_client_certificate,
  read_certificate_file,
  read_env_client_certificate,
} from '@/utils/client-certificate';
import { logger } from '@/utils/logger';

const PASSWORD = 'FAKE-key-password';
const PLAIN = create_self_signed_certificate();
const ENCRYPTED = create_self_signed_certificate({ password: PASSWORD });
const EC = create_self_signed_certificate({ key_type: 'ec' });
const SHORT = create_self_signed_certificate({ modulus_length: 1024 });
const PEM = PLAIN.certificate + PLAIN.private_key;

let directory: string;
let path: string;

beforeEach(() => {
  vi.stubEnv('ATLAS_CLIENT_SECRET', '');
  directory = mkdtempSync(join(tmpdir(), 'atlas-client-certificate-'));
  path = join(directory, 'app.pem');
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('parse_client_certificate (#778)', () => {
  it.each([
    ['the certificate first', PEM],
    ['the private key first', PLAIN.private_key + PLAIN.certificate],
    [
      'text between the blocks',
      `Bag Attributes\n${PLAIN.private_key}subject=x\n${PLAIN.certificate}`,
    ],
  ])('returns the certificate and its key from a PEM with %s', (_order, pem) => {
    expect(parse_client_certificate(pem, 'clientCertificate')).toBe(PEM);
  });

  it('decrypts the key, so the password is needed once', () => {
    const pem = ENCRYPTED.certificate + ENCRYPTED.private_key;

    const parsed = parse_client_certificate(pem, 'clientCertificate', PASSWORD);

    expect(parsed).toContain('-----BEGIN PRIVATE KEY-----');
    expect(parse_client_certificate(parsed, 'clientCertificate')).toBe(parsed);
  });

  it.each([
    ['no certificate', PLAIN.private_key, undefined, 'holds no PEM certificate'],
    ['no private key', PLAIN.certificate, undefined, 'holds no private key Atlas can read'],
    [
      'an encrypted key without its password',
      ENCRYPTED.certificate + ENCRYPTED.private_key,
      undefined,
      'holds no private key Atlas can read',
    ],
    [
      'an encrypted key with a wrong password',
      ENCRYPTED.certificate + ENCRYPTED.private_key,
      'FAKE-wrong-password',
      'holds no private key Atlas can read',
    ],
    [
      'the key of another certificate',
      PLAIN.certificate + ENCRYPTED.private_key,
      PASSWORD,
      'does not belong to its first certificate',
    ],
    [
      'an elliptic-curve key',
      EC.certificate + EC.private_key,
      undefined,
      'must hold an RSA key of at least 2048 bits',
    ],
    [
      'a short RSA key, which cannot sign the token request',
      SHORT.certificate + SHORT.private_key,
      undefined,
      'must hold an RSA key of at least 2048 bits',
    ],
  ])('refuses %s without printing the key or password', (_case, pem, password, message) => {
    let thrown: unknown;
    try {
      parse_client_certificate(pem, 'clientCertificate', password);
    } catch (error) {
      thrown = error;
    }

    const text = `${String(thrown)} ${String((thrown as Error).cause)}`;
    expect(thrown).toBeInstanceOf(ConfigError);
    expect(text).toContain(message);
    expect(text).toContain('clientCertificate');
    expect(text).not.toContain('-----BEGIN');
    if (password !== undefined) expect(text).not.toContain(password);
  });
});

describe('describe_client_certificate (#778)', () => {
  it('names the thumbprint Microsoft Entra ID shows and the expiry date, and no key', () => {
    const description = describe_client_certificate(PEM);

    expect(description).toMatch(/^certificate [0-9A-F]{40} \(expires 2049-12-31\)$/);
  });

  it('describes a certificate it cannot read instead of failing', () => {
    expect(describe_client_certificate('not a certificate')).toBe('certificate <unreadable>');
  });
});

describe('read_certificate_file (#778)', () => {
  it('names a file it cannot read', () => {
    expect(() => read_certificate_file(path, 'the setting')).toThrow(
      `Cannot read client certificate file "${path}".`,
    );
  });

  it('never repeats a PEM given in place of its path', () => {
    let thrown: unknown;
    try {
      read_certificate_file(PEM, 'the setting');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ConfigError);
    expect((thrown as Error).message).toBe('the setting must be a file path, not PEM text.');
    expect((thrown as Error).cause).toBeUndefined();
  });

  it.each([
    ['warns when group or others can read the key', 0o644, 1],
    ['stays silent when only the owner can read it', 0o600, 0],
  ])('%s', (_behaviour, mode, warnings) => {
    writeFileSync(path, PEM);
    chmodSync(path, mode);

    expect(read_certificate_file(path, 'the setting')).toBe(PEM);
    expect(logger.warn).toHaveBeenCalledTimes(warnings);
  });
});

describe('read_env_client_certificate (#778)', () => {
  it('returns undefined when neither variable is set', () => {
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', '');
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PASSWORD', '');

    expect(read_env_client_certificate()).toBeUndefined();
  });

  it('reads the file the path names and decrypts it with the password', () => {
    writeFileSync(path, ENCRYPTED.certificate + ENCRYPTED.private_key, { mode: 0o600 });
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', path);
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PASSWORD', PASSWORD);

    expect(read_env_client_certificate()).toContain(ENCRYPTED.certificate);
  });

  it('refuses a client secret beside it, naming both variables and reading no file', () => {
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', path);
    vi.stubEnv('ATLAS_CLIENT_SECRET', '<redacted>');

    expect(() => read_env_client_certificate()).toThrow(
      'ATLAS_CLIENT_SECRET and ATLAS_CLIENT_CERTIFICATE_PATH are both set. Keep one of them.',
    );
  });

  it('refuses a password without a path', () => {
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', '');
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PASSWORD', PASSWORD);

    expect(() => read_env_client_certificate()).toThrow(
      'ATLAS_CLIENT_CERTIFICATE_PASSWORD needs ATLAS_CLIENT_CERTIFICATE_PATH.',
    );
  });
});
