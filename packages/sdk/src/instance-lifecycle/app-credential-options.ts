import { build_graph_credential, type GraphCredential } from '@wisecom/atlas-core';
import { ConfigError, type AtlasTenantConfig } from '@wisecom/atlas-types';

type AppCredentialOptions = Pick<
  AtlasTenantConfig,
  'clientSecret' | 'clientCertificate' | 'clientCertificatePassword'
>;

/** Maps the public credential options to the one credential the app signs in with. */
export function normalize_app_credential(options: AppCredentialOptions): GraphCredential {
  const { clientSecret: secret, clientCertificate: certificate } = options;
  const password = options.clientCertificatePassword;
  assert_optional_text(secret, 'clientSecret');
  assert_optional_text(certificate, 'clientCertificate');
  assert_optional_text(password, 'clientCertificatePassword');
  return build_graph_credential(
    {
      ...(secret !== undefined ? { client_secret: secret } : {}),
      ...(certificate !== undefined ? { client_certificate: certificate } : {}),
    },
    { client_secret: 'clientSecret', client_certificate: 'clientCertificate' },
    password,
  );
}

function assert_optional_text(value: unknown, option: keyof AppCredentialOptions): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !value.trim()) {
    throw new ConfigError(`${option} must be a nonblank string.`);
  }
}
