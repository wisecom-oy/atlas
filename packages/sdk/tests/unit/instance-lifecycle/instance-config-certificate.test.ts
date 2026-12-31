import { describe, expect, it } from 'vitest';
import { ConfigError } from '@wisecom/atlas-types';
import type { AtlasInstanceConfig } from '@wisecom/atlas-types';
import { create_self_signed_certificate } from '@wisecom/atlas-types/testing/self-signed-certificate';
import { normalize_config } from '@/instance-lifecycle/instance-config';

const PASSWORD = 'FAKE-key-password';
const PEM = create_self_signed_certificate();
const ENCRYPTED = create_self_signed_certificate({ password: PASSWORD });
const CERTIFICATE = PEM.certificate + PEM.private_key;
const BASE: AtlasInstanceConfig = {
  tenantId: 'tenant-example',
  clientId: 'client-example',
  s3Endpoint: 'https://storage.example.com',
  s3AccessKey: '<redacted>',
  s3SecretKey: '<redacted>',
  encryptionPassphrase: '<redacted>'.repeat(2),
};

describe('normalize_config clientCertificate (#778)', () => {
  it('leaves no certificate behind when the instance signs in with a secret', () => {
    const config = normalize_config({ ...BASE, clientSecret: '<redacted>' });

    expect(config.client_secret).toBe('<redacted>');
    expect(config).not.toHaveProperty('client_certificate');
  });

  it('maps the certificate and leaves no client secret behind', () => {
    const config = normalize_config({ ...BASE, clientCertificate: CERTIFICATE });

    expect(config.client_certificate).toBe(CERTIFICATE);
    expect(config).not.toHaveProperty('client_secret');
  });

  it('decrypts the key with clientCertificatePassword and drops the password', () => {
    const config = normalize_config({
      ...BASE,
      clientCertificate: ENCRYPTED.certificate + ENCRYPTED.private_key,
      clientCertificatePassword: PASSWORD,
    });

    expect(config.client_certificate).toContain('-----BEGIN PRIVATE KEY-----');
    expect(JSON.stringify(config)).not.toContain(PASSWORD);
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'both credentials',
      { clientSecret: '<redacted>', clientCertificate: CERTIFICATE },
      'clientSecret and clientCertificate are both set',
    ],
    ['no credential', {}, 'clientSecret or clientCertificate is required'],
    [
      'a path instead of PEM text',
      { clientCertificate: '/etc/app.pem' },
      'clientCertificate holds no',
    ],
    ['a certificate that is not a string', { clientCertificate: 42 }, 'clientCertificate must be'],
    [
      'a password without a certificate',
      { clientSecret: '<redacted>', clientCertificatePassword: PASSWORD },
      'A certificate password needs clientCertificate',
    ],
  ])('rejects %s', (_label, credential, message) => {
    const normalize = (): unknown =>
      normalize_config({ ...BASE, ...credential } as AtlasInstanceConfig);

    expect(normalize).toThrow(ConfigError);
    expect(normalize).toThrow(message);
  });
});
