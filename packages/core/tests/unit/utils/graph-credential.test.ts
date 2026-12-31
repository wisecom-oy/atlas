import { describe, it, expect } from 'vitest';
import { ConfigError } from '@wisecom/atlas-types';
import { create_self_signed_certificate } from '@wisecom/atlas-types/testing/self-signed-certificate';
import { build_graph_credential, merge_graph_sources } from '@/utils/graph-credential';

const IDENTITY = { tenant_id: 'tid', client_id: 'cid' };
const SECRET = { client_secret: '<redacted>' };
const PEM = create_self_signed_certificate();
const CERTIFICATE = { client_certificate: PEM.certificate + PEM.private_key };
const OPTIONS = { client_secret: 'clientSecret', client_certificate: 'clientCertificate' };

describe('merge_graph_sources (#778)', () => {
  it.each([
    ['certificate', CERTIFICATE, SECRET],
    ['client secret', SECRET, CERTIFICATE],
  ])('drops the lower %s when the higher source sets the other kind', (_kind, lower, higher) => {
    expect(merge_graph_sources({ ...IDENTITY, ...lower }, higher)).toEqual({
      ...IDENTITY,
      ...higher,
    });
  });

  it('treats an empty value as unset', () => {
    expect(
      merge_graph_sources({ ...IDENTITY, ...CERTIFICATE }, { client_secret: '' }),
    ).toMatchObject(CERTIFICATE);
    expect(() => build_graph_credential({ client_secret: '' })).toThrow('is required');
  });

  it('keeps the credential when the higher source sets none', () => {
    expect(merge_graph_sources({ ...IDENTITY, ...CERTIFICATE }, { tenant_id: 'other' })).toEqual({
      ...IDENTITY,
      ...CERTIFICATE,
      tenant_id: 'other',
    });
  });
});

describe('build_graph_credential (#778)', () => {
  it.each([
    ['a client secret', SECRET],
    ['a certificate', CERTIFICATE],
  ])('returns %s and nothing else', (_kind, credential) => {
    expect(build_graph_credential({ ...IDENTITY, ...credential }, OPTIONS)).toEqual(credential);
  });

  it.each([
    [
      'both kinds',
      { ...SECRET, ...CERTIFICATE },
      undefined,
      'clientSecret and clientCertificate are both set',
    ],
    ['neither', {}, undefined, 'clientSecret or clientCertificate is required'],
    [
      'a password without a certificate',
      SECRET,
      'FAKE-key-password',
      'A certificate password needs clientCertificate',
    ],
  ])('refuses %s', (_case, values, password, message) => {
    const build = (): unknown => build_graph_credential(values, OPTIONS, password);

    expect(build).toThrow(ConfigError);
    expect(build).toThrow(message);
  });
});
